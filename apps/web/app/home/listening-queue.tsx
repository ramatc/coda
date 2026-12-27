"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { Check, X } from "lucide-react";
import { buttonVariants } from "@coda/ui";
import { markListened, rateAlbum } from "../../lib/albums";
import { trackEvents } from "../../lib/events";
import {
  unmarkWantToListen,
  type WantToListenEntry,
} from "../../lib/want-to-listen";
import { RateAfterListen } from "./rate-after-listen";
import { ArtistLink } from "../artists/artist-link";

/** How many saved albums the Home strip shows; the rest live on the profile. */
export const LISTENING_QUEUE_COUNT = 6;

interface ListeningQueueProps {
  /** The viewer's unresolved want-to-listen entries, newest first. */
  entries: WantToListenEntry[];
  /** The full backlog: the viewer's profile, where the section lives. */
  seeAllHref: string;
}

const ICON_ACTION = buttonVariants({ variant: "tertiary", size: "sm" });

/**
 * "Your queue" on `/home` (client island): the latest saved albums as covers,
 * each linking to its detail page, with Listened (logs a listen, then offers
 * an optional rating) and Remove (optimistic, rolled back on failure). Renders
 * NOTHING when the queue is empty — Home stays about music, not empty boxes;
 * saving from a recommendation card refreshes the page and makes it appear.
 */
export function ListeningQueue({ entries, seeAllHref }: ListeningQueueProps) {
  const { getToken } = useAuth();
  const router = useRouter();
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  // Entries that just logged a listen and now offer an optional rating. Kept
  // whole: the listen auto-resolves the entry server-side, so a refresh from
  // another action would otherwise drop it before the user could rate.
  const [prompts, setPrompts] = useState<Map<string, WantToListenEntry>>(
    new Map(),
  );
  const [error, setError] = useState<string | null>(null);

  const fromServer = entries
    .filter((entry) => !hiddenIds.has(entry.id))
    .slice(0, LISTENING_QUEUE_COUNT);
  const visible = [
    ...fromServer,
    ...[...prompts.values()].filter(
      (kept) => !fromServer.some((entry) => entry.id === kept.id),
    ),
  ];
  if (visible.length === 0) {
    return null;
  }

  function toggle(setter: typeof setHiddenIds, id: string, on: boolean): void {
    setter((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function refresh(): void {
    try {
      router.refresh();
    } catch (refreshFailure) {
      console.error(
        "ListeningQueue: router.refresh() threw after a successful action",
        refreshFailure,
      );
    }
  }

  async function withPending(
    id: string,
    action: (token: string | null) => Promise<void>,
    fallbackError: string,
  ): Promise<boolean> {
    toggle(setPendingIds, id, true);
    setError(null);
    try {
      await action(await getToken());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : fallbackError);
      return false;
    } finally {
      toggle(setPendingIds, id, false);
    }
  }

  async function handleRemove(entry: WantToListenEntry): Promise<void> {
    toggle(setHiddenIds, entry.id, true);
    const ok = await withPending(
      entry.id,
      (token) => unmarkWantToListen(token, entry.albumId),
      "Could not remove this album from your want-to-listen list.",
    );
    if (ok) {
      void getToken()
        .then((token) =>
          trackEvents(token, [
            { type: "listening_queue_removed", albumId: entry.albumId },
          ]),
        )
        .catch(() => {
          // A token failure must not surface: analytics is best-effort.
        });
      refresh();
    } else {
      toggle(setHiddenIds, entry.id, false);
    }
  }

  async function handleListened(entry: WantToListenEntry): Promise<void> {
    const ok = await withPending(
      entry.id,
      (token) => markListened(token, entry.albumId),
      "Could not mark this album as listened.",
    );
    if (ok) setPrompts((prev) => new Map(prev).set(entry.id, entry));
  }

  /** The listen auto-resolves the entry server-side, so it leaves the queue. */
  function finishListened(id: string): void {
    setPrompts((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    toggle(setHiddenIds, id, true);
    refresh();
  }

  async function handleRate(
    entry: WantToListenEntry,
    score: number,
  ): Promise<void> {
    const ok = await withPending(
      entry.id,
      (token) => rateAlbum(token, entry.albumId, score),
      "Could not save your rating.",
    );
    if (ok) finishListened(entry.id);
  }

  return (
    <section aria-label="Your queue" className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-text-secondary">
          Your queue
        </h2>
        <Link
          href={seeAllHref}
          className="text-xs font-medium text-coda hover:underline"
        >
          See all →
        </Link>
      </div>
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="scrollbar-hide flex gap-4 overflow-x-auto pb-1 lg:grid lg:grid-cols-6 lg:gap-5 lg:overflow-visible lg:pb-0">
        {visible.map((entry) => {
          const { album } = entry;
          const pending = pendingIds.has(entry.id);
          return (
            <li
              key={entry.id}
              className="flex w-36 shrink-0 flex-col gap-2 lg:w-full"
            >
              <Link
                href={`/albums/${album.id}`}
                className="flex flex-col gap-2"
              >
                {album.coverUrl ? (
                  // Remote cover art rendered with a plain <img>; next/image
                  // remote-pattern config is deferred (same as the search grid).
                  <img
                    src={album.coverUrl}
                    alt={`${album.title} cover`}
                    className="aspect-square w-full rounded-artwork object-cover"
                  />
                ) : (
                  <div
                    className="flex aspect-square w-full items-center justify-center rounded-artwork bg-surface-2 text-lg font-semibold text-text-primary"
                    aria-hidden="true"
                  >
                    {album.title.charAt(0).toUpperCase()}
                  </div>
                )}
                <span className="line-clamp-1 text-sm font-medium">
                  {album.title}
                </span>
              </Link>
              <ArtistLink
                id={album.primaryArtistId ?? null}
                name={album.primaryArtistName}
                className="line-clamp-1 w-fit max-w-full text-xs opacity-70"
              />
              {prompts.has(entry.id) ? (
                <RateAfterListen
                  pending={pending}
                  onRate={(score) => void handleRate(entry, score)}
                  onSkip={() => finishListened(entry.id)}
                />
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleListened(entry)}
                    disabled={pending}
                    aria-label={`Mark ${album.title} as listened`}
                    title="Log a listen"
                    className={ICON_ACTION}
                  >
                    <Check aria-hidden="true" className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRemove(entry)}
                    disabled={pending}
                    aria-label={`Remove ${album.title} from your queue`}
                    title="Remove from your queue"
                    className={ICON_ACTION}
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
