"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import {
  dismissRecommendation,
  type Recommendation,
  type RecommendationsResult,
  type RecommendationsStatus,
} from "../../lib/recommendations";

interface RecommendationsProps {
  /** The server-fetched recommendations (strongest first), or a load error. */
  result: RecommendationsResult;
}

type EmptyStatus = Exclude<RecommendationsStatus, "ok">;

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
 * cards — each linking to the album detail page (`/albums/[id]`) — with a Dismiss
 * control. Dismissing calls the API, optimistically hides the card, then
 * `router.refresh()`es so the server page refetches the (now shorter) list —
 * the same server-authoritative pattern as the album-actions island. A failed
 * dismiss surfaces an inline error and keeps the card (no optimistic removal on
 * failure). An empty list renders the empty state matching the API's `status`
 * (never a generic one), and a failed load renders a retryable error.
 *
 * Only recommendations are surfaced here — NOT the user's own activity (that
 * lives at `/activity`), per the spec's `/home` scope ("surfaces
 * recommendations/highlights only").
 */
export function Recommendations({ result }: RecommendationsProps) {
  const { getToken } = useAuth();
  const router = useRouter();
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  // A SET, not a single "current pending id": dismisses are per-card and can
  // overlap, so one scalar would hand the pending flag over to whichever card
  // was clicked last and re-enable the first card's button while its own
  // request is still in flight — letting the user fire a second concurrent
  // dismiss for the same recommendation.
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const items = result.kind === "loaded" ? result.items : [];
  const visible = items.filter((item) => !dismissedIds.has(item.id));

  async function handleDismiss(id: string): Promise<void> {
    setPendingIds((prev) => new Set(prev).add(id));
    setError(null);
    try {
      const token = await getToken();
      await dismissRecommendation(token, id);
      setDismissedIds((prev) => new Set(prev).add(id));
      // The dismiss already succeeded and the card was already hidden above, so
      // a throwing `router.refresh()` here must not escape into the catch
      // below: that would leave an error banner claiming the dismiss failed
      // sitting next to a card that is correctly gone.
      try {
        router.refresh();
      } catch (refreshFailure) {
        console.error(
          "Recommendations: router.refresh() threw after a successful dismiss",
          refreshFailure,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not dismiss this recommendation.",
      );
    } finally {
      // Clears only THIS card's entry, leaving any other card's still in-flight
      // dismiss blocked.
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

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
          className="rounded-full border border-border-strong px-3 py-1 text-xs font-medium"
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
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {visible.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-4 rounded-panel border border-border-subtle p-3"
          >
            <Link
              href={`/albums/${item.album.id}`}
              className="flex flex-1 items-center gap-4"
            >
              {item.album.coverUrl ? (
                // Remote cover art rendered with a plain <img>; next/image
                // remote-pattern config is deferred (same as the search grid).
                <img
                  src={item.album.coverUrl}
                  alt={`${item.album.title} cover`}
                  className="h-16 w-16 rounded-artwork object-cover"
                  data-testid="recommendation-cover"
                />
              ) : (
                <div
                  className="flex h-16 w-16 items-center justify-center rounded-artwork bg-surface-2 text-xl font-semibold text-text-secondary"
                  data-testid="recommendation-cover-placeholder"
                >
                  {item.album.title.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-semibold">
                  {item.album.title}
                </span>
                <span className="text-xs opacity-70">
                  {item.album.primaryArtistName}
                  {item.album.releaseYear ? ` · ${item.album.releaseYear}` : ""}
                </span>
                <span className="text-xs font-medium text-text-secondary">
                  {reasonLabel(item)}
                </span>
              </div>
            </Link>
            <button
              type="button"
              onClick={() => void handleDismiss(item.id)}
              disabled={pendingIds.has(item.id)}
              className="shrink-0 rounded-full border border-border-strong px-3 py-1 text-xs font-medium opacity-70 hover:opacity-100 disabled:opacity-40"
              aria-label={`Dismiss ${item.album.title}`}
            >
              {pendingIds.has(item.id) ? "Dismissing…" : "Dismiss"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
