"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { Bookmark, Check, X } from "lucide-react";
import { buttonVariants, cn } from "@coda/ui";
import { markListened, rateAlbum } from "../../lib/albums";
import { trackEvents, type ProductEventType } from "../../lib/events";
import { markWantToListen, unmarkWantToListen } from "../../lib/want-to-listen";
import {
  dismissRecommendation,
  type Recommendation,
  type RecommendationsResult,
  type RecommendationsStatus,
} from "../../lib/recommendations";
import { RateAfterListen } from "./rate-after-listen";
import { ArtistLink } from "../artists/artist-link";

interface RecommendationsProps {
  /** The server-fetched recommendations (strongest first), or a load error. */
  result: RecommendationsResult;
}

type EmptyStatus = Exclude<RecommendationsStatus, "ok">;

/** How long the "Saved to your queue · Undo" notice stays up. */
const UNDO_WINDOW_MS = 5000;

/**
 * The API's 409 wording when the album is already on the list (a second tab, a
 * stale render). The user's intent — "keep this for later" — is already true,
 * so it is treated as a successful save rather than an error.
 */
const ALREADY_SAVED = /already on your want-to-listen list/i;

/** The album just saved, kept so the notice can offer Undo. */
interface SavedNotice {
  id: string;
  albumId: string;
  title: string;
}

function addTo(set: Set<string>, id: string): Set<string> {
  return new Set(set).add(id);
}

function removeFrom(set: Set<string>, id: string): Set<string> {
  const next = new Set(set);
  next.delete(id);
  return next;
}

/** The card's quieter actions; "Save" alone carries the primary fill. */
const SECONDARY_ACTION = buttonVariants({ variant: "tertiary", size: "sm" });

/**
 * Copy + next step for each reason the list can be empty. Each one names the
 * real cause, so nobody is told to "rate more albums" when the catalog simply
 * has nothing for them or when the request failed.
 */
const EMPTY_STATES: Record<
  EmptyStatus,
  { message: string; actionLabel: string; href: string }
> = {
  needs_preferences: {
    message: "Tell us what you like and we'll start recommending albums.",
    actionLabel: "Pick your genres",
    href: "/onboarding",
  },
  no_candidates: {
    message:
      "Nothing in the catalog matches your taste yet. New albums arrive regularly.",
    actionLabel: "Browse albums",
    href: "/search",
  },
  exhausted: {
    message:
      "You've been through every recommendation for now. Rate or log a few more albums to unlock new ones.",
    actionLabel: "Find albums to rate",
    href: "/search",
  },
};

/** Human-facing "why" line for a recommendation, orphan-safe for a null reason. */
function reasonLabel(recommendation: Recommendation): string {
  if (recommendation.reason.matchedArtist) {
    return "Because you follow this artist";
  }
  if (recommendation.reason.topGenre) {
    return `Because you like ${recommendation.reason.topGenre}`;
  }
  return "Recommended for you";
}

/**
 * Home recommendations island (client): renders the viewer's recommendation
 * cards — each linking to the album detail page (`/albums/[id]`) — with three
 * actions, without leaving `/home`:
 * - Save (primary): adds the album to want-to-listen. Optimistic — the card
 *   leaves at once, a "Saved to your queue · Undo" notice stays for 5 s, and a
 *   failed save brings the card back with the error.
 * - Listened: logs a listen, then offers an optional 1-10 rating (Skip closes
 *   it; the listen is recorded either way), like a diary entry.
 * - Not for me: dismisses the recommendation (only after the API confirms).
 * Every successful write `router.refresh()`es so the server page agrees. An
 * empty list renders the empty state matching the API's `status` (never a
 * generic one), and a failed load renders a retryable error.
 *
 * Only recommendations are surfaced here — NOT the user's own activity (that
 * lives at `/activity`), per the spec's `/home` scope ("surfaces
 * recommendations/highlights only").
 */
export function Recommendations({ result }: RecommendationsProps) {
  const { getToken } = useAuth();
  const router = useRouter();
  // Cards removed from view: dismissed, saved or listened. The server excludes
  // them too (read-time exclusion), so a refresh agrees with this set.
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  // A SET, not a single "current pending id": actions are per-card and can
  // overlap, so one scalar would re-enable a card whose request is still in
  // flight and let the user fire a second concurrent action on it.
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  // Cards that just logged a listen and now offer an optional rating. The
  // whole item is kept, not just its id: the listen makes the server exclude
  // the album, so a refresh triggered by ANOTHER card would otherwise drop the
  // card, and its prompt, before the user had the chance to rate.
  const [prompts, setPrompts] = useState<Map<string, Recommendation>>(
    new Map(),
  );
  const [saved, setSaved] = useState<SavedNotice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(null), UNDO_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [saved]);

  const items = result.kind === "loaded" ? result.items : [];

  // Impressions: one per card the server rendered. Re-sent after a refresh
  // (new `result`), which is fine: the API keeps one per user, album and day.
  useEffect(() => {
    if (items.length === 0) return;
    void getToken()
      .then((token) =>
        trackEvents(
          token,
          items.map((item) => ({
            type: "recommendation_impression",
            albumId: item.album.id,
            recommendationId: item.id,
          })),
        ),
      )
      .catch(() => {
        // A token failure must not surface: analytics is best-effort.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per server result
  }, [result]);

  /** Fire-and-forget analytics for one card; never awaited by the action. */
  function track(type: ProductEventType, item: Recommendation): void {
    void getToken()
      .then((token) =>
        trackEvents(token, [
          { type, albumId: item.album.id, recommendationId: item.id },
        ]),
      )
      .catch(() => {
        // A token failure must not surface: analytics is best-effort.
      });
  }

  const fromServer = items.filter((item) => !hiddenIds.has(item.id));
  const visible = [
    ...fromServer,
    ...[...prompts.values()].filter(
      (kept) => !fromServer.some((item) => item.id === kept.id),
    ),
  ];

  /**
   * Re-syncs the server page after a successful write. A throwing refresh must
   * not surface as a failure of the write that already succeeded.
   */
  function refresh(): void {
    try {
      router.refresh();
    } catch (refreshFailure) {
      console.error(
        "Recommendations: router.refresh() threw after a successful action",
        refreshFailure,
      );
    }
  }

  /** Runs one card's request with its pending flag, surfacing a failure. */
  async function withPending(
    id: string,
    action: (token: string | null) => Promise<void>,
    fallbackError: string,
  ): Promise<boolean> {
    setPendingIds((prev) => addTo(prev, id));
    setError(null);
    try {
      await action(await getToken());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : fallbackError);
      return false;
    } finally {
      setPendingIds((prev) => removeFrom(prev, id));
    }
  }

  async function handleDismiss(item: Recommendation): Promise<void> {
    const ok = await withPending(
      item.id,
      (token) => dismissRecommendation(token, item.id),
      "Could not dismiss this recommendation.",
    );
    if (ok) {
      setHiddenIds((prev) => addTo(prev, item.id));
      track("recommendation_dismissed", item);
      refresh();
    }
  }

  /** Optimistic: the card leaves at once and comes back if the save fails. */
  async function handleSave(item: Recommendation): Promise<void> {
    setHiddenIds((prev) => addTo(prev, item.id));
    const ok = await withPending(
      item.id,
      async (token) => {
        try {
          await markWantToListen(token, item.album.id);
        } catch (err) {
          if (!(err instanceof Error && ALREADY_SAVED.test(err.message))) {
            throw err;
          }
        }
      },
      "Could not add this album to your want-to-listen list.",
    );
    if (ok) {
      setSaved({
        id: item.id,
        albumId: item.album.id,
        title: item.album.title,
      });
      track("recommendation_saved", item);
      refresh();
    } else {
      setHiddenIds((prev) => removeFrom(prev, item.id));
    }
  }

  async function handleUndo(notice: SavedNotice): Promise<void> {
    setSaved(null);
    const ok = await withPending(
      notice.id,
      (token) => unmarkWantToListen(token, notice.albumId),
      "Could not remove this album from your want-to-listen list.",
    );
    if (ok) {
      setHiddenIds((prev) => removeFrom(prev, notice.id));
      refresh();
    }
  }

  /** Logs the listen, then keeps the card open for an optional rating. */
  async function handleListened(item: Recommendation): Promise<void> {
    const ok = await withPending(
      item.id,
      (token) => markListened(token, item.album.id),
      "Could not mark this album as listened.",
    );
    if (ok) {
      setPrompts((prev) => new Map(prev).set(item.id, item));
      track("recommendation_listened", item);
    }
  }

  /** Closes the rating prompt; the listen is already recorded either way. */
  function finishListened(id: string): void {
    setPrompts((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    setHiddenIds((prev) => addTo(prev, id));
    refresh();
  }

  async function handleRate(
    item: Recommendation,
    score: number,
  ): Promise<void> {
    const ok = await withPending(
      item.id,
      (token) => rateAlbum(token, item.album.id, score),
      "Could not save your rating.",
    );
    if (ok) {
      track("recommendation_rated", item);
      finishListened(item.id);
    }
  }

  const notice = saved ? (
    // Fixed overlay, not in the page flow: when it closes on its own the cards
    // must not jump up under the pointer (that caused misclicks).
    <div
      role="status"
      className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-panel border border-border-subtle bg-surface-2 px-3 py-2 text-sm shadow-lg"
    >
      <span>Saved to your queue</span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        onClick={() => void handleUndo(saved)}
        className={buttonVariants({ variant: "tertiary", size: "sm" })}
      >
        Undo
      </button>
    </div>
  ) : null;

  if (result.kind === "error") {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-3 text-sm"
        data-testid="recommendations-error"
      >
        <span>We couldn't load your recommendations right now.</span>
        <button
          type="button"
          onClick={() => router.refresh()}
          className={buttonVariants({ variant: "secondary", size: "sm" })}
        >
          Try again
        </button>
      </div>
    );
  }

  if (visible.length === 0) {
    // The list the server sent was non-empty but the user dismissed every
    // card: that is exhaustion, whatever the original status said.
    const empty =
      EMPTY_STATES[result.status === "ok" ? "exhausted" : result.status];
    return (
      <div className="flex flex-col gap-4">
        {notice}
        {error ? (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div
          className="flex flex-col items-start gap-2 text-sm"
          data-testid="recommendations-empty"
        >
          <p className="opacity-70">{empty.message}</p>
          <Link
            href={empty.href}
            className="text-xs font-semibold text-text-secondary underline-offset-4 hover:underline"
          >
            {empty.actionLabel}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {notice}
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {visible.map((item) => {
          const pending = pendingIds.has(item.id);
          const title = item.album.title;
          return (
            <li
              key={item.id}
              className="flex flex-col gap-3 rounded-panel border border-border-subtle p-3"
            >
              <div className="relative flex items-center gap-4">
                {item.album.coverUrl ? (
                  // Remote cover art rendered with a plain <img>; next/image
                  // remote-pattern config is deferred (same as the search grid).
                  <img
                    src={item.album.coverUrl}
                    alt={`${title} cover`}
                    className="h-16 w-16 rounded-artwork object-cover"
                    data-testid="recommendation-cover"
                  />
                ) : (
                  <div
                    className="flex h-16 w-16 items-center justify-center rounded-artwork bg-surface-2 text-xl font-semibold text-text-secondary"
                    data-testid="recommendation-cover-placeholder"
                  >
                    {title.charAt(0).toUpperCase()}
                  </div>
                )}
                <div className="flex flex-col gap-0.5">
                  {/* Stretched over the row, so the whole body opens the album. */}
                  <Link
                    href={`/albums/${item.album.id}`}
                    onClick={() => track("recommendation_opened", item)}
                    className="text-sm font-semibold after:absolute after:inset-0"
                  >
                    {title}
                  </Link>
                  <span className="text-xs opacity-70">
                    <ArtistLink
                      id={item.album.primaryArtistId ?? null}
                      name={item.album.primaryArtistName}
                      className="[&[href]]:relative [&[href]]:z-10"
                    />
                    {item.album.releaseYear
                      ? ` · ${item.album.releaseYear}`
                      : ""}
                  </span>
                  <span className="text-xs font-medium text-text-secondary">
                    {reasonLabel(item)}
                  </span>
                </div>
              </div>
              {prompts.has(item.id) ? (
                <RateAfterListen
                  pending={pending}
                  onRate={(score) => void handleRate(item, score)}
                  onSkip={() => finishListened(item.id)}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleSave(item)}
                    disabled={pending}
                    aria-label={`Save ${title}`}
                    title="Save to your listening queue"
                    className={buttonVariants({
                      variant: "primary",
                      size: "sm",
                    })}
                  >
                    <Bookmark aria-hidden="true" className="h-4 w-4" />
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleListened(item)}
                    disabled={pending}
                    aria-label={`Mark ${title} as listened`}
                    title="Log a listen"
                    className={SECONDARY_ACTION}
                  >
                    <Check aria-hidden="true" className="h-4 w-4" />
                    Listened
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDismiss(item)}
                    disabled={pending}
                    aria-label={`Not for me: ${title}`}
                    title="Hide this recommendation"
                    className={cn(SECONDARY_ACTION, "ml-auto")}
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                    Not for me
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
