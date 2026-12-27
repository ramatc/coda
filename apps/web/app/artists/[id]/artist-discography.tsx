"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { Bookmark, BookmarkCheck, Check } from "lucide-react";
import { buttonVariants, cn } from "@coda/ui";
import type {
  ArtistAlbum,
  ArtistAlbumFilter,
  ArtistAlbumSort,
  ArtistAlbumsPage,
} from "@coda/types";
import { fetchArtistAlbums } from "../../../lib/artists";
import { markListened, rateAlbum } from "../../../lib/albums";
import {
  markWantToListen,
  unmarkWantToListen,
} from "../../../lib/want-to-listen";
import { RateAfterListen } from "../../home/rate-after-listen";

interface ArtistDiscographyProps {
  artistId: string;
  signedIn: boolean;
  /** First page for the initial view, fetched by the server so it is in the HTML. */
  initialPage: ArtistAlbumsPage;
  /** Initial view, read from `?sort=&filter=` so Back restores it. */
  initialSort?: ArtistAlbumSort;
  initialFilter?: ArtistAlbumFilter;
}

const SORTS: { value: ArtistAlbumSort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "top_rated", label: "Top rated" },
  { value: "popularity", label: "Popular" },
];

const FILTERS: { value: ArtistAlbumFilter; label: string; empty: string }[] = [
  { value: "all", label: "All", empty: "No albums by this artist yet." },
  {
    value: "listened",
    label: "Listened",
    empty: "You haven't listened to any of these albums yet.",
  },
  {
    value: "unheard",
    label: "Unheard",
    empty: "You've heard everything here. Impressive.",
  },
  {
    value: "saved",
    label: "Saved",
    empty: "You have none of this artist's albums in your queue.",
  },
];

const ICON_ACTION = buttonVariants({ variant: "tertiary", size: "sm" });

/**
 * Interactive discography (client island). The server renders the first page;
 * changing sort or filter refetches from the first page (aborting a stale
 * request), and "Show more" appends the next cursor page. Signed-in viewers
 * get personal filters and the Sprint 1 quick actions: Save (optimistic,
 * rolled back on failure) and Listened (then an optional rating). Each cover
 * and title is ONE link; actions sit outside it, so links never nest.
 */
export function ArtistDiscography({
  artistId,
  signedIn,
  initialPage,
  initialSort = "newest",
  initialFilter = "all",
}: ArtistDiscographyProps) {
  const { getToken } = useAuth();
  const router = useRouter();
  const [sort, setSort] = useState<ArtistAlbumSort>(initialSort);
  const [filter, setFilter] = useState<ArtistAlbumFilter>(initialFilter);
  const [items, setItems] = useState(initialPage.items);
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [total, setTotal] = useState(initialPage.total);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [rating, setRating] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  const sorts = SORTS.filter(
    (s) => s.value !== "popularity" || initialPage.popularityAvailable,
  );

  async function load(
    nextSort: ArtistAlbumSort,
    nextFilter: ArtistAlbumFilter,
    cursor: string | null,
  ): Promise<void> {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setLoadError(false);
    try {
      const token = signedIn ? await getToken() : null;
      const result = await fetchArtistAlbums(
        token,
        artistId,
        { sort: nextSort, filter: nextFilter, cursor },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setItems((prev) => (cursor ? [...prev, ...result.items] : result.items));
      setNextCursor(result.nextCursor);
      setTotal(result.total);
    } catch {
      if (!controller.signal.aborted) setLoadError(true);
    } finally {
      if (request.current === controller) setLoading(false);
    }
  }

  function changeView(
    nextSort: ArtistAlbumSort,
    nextFilter: ArtistAlbumFilter,
  ) {
    setSort(nextSort);
    setFilter(nextFilter);
    // Keep the view in the URL (replace, not push) so Back from an album
    // returns to the same sort and filter.
    const params = new URLSearchParams();
    if (nextSort !== "newest") params.set("sort", nextSort);
    if (nextFilter !== "all") params.set("filter", nextFilter);
    const query = params.toString();
    try {
      router.replace(query ? `?${query}` : "?", { scroll: false });
    } catch (err) {
      console.error("ArtistDiscography: router.replace() threw", err);
    }
    void load(nextSort, nextFilter, null);
  }

  function patch(
    albumId: string,
    viewer: Partial<NonNullable<ArtistAlbum["viewer"]>>,
  ) {
    setItems((prev) =>
      prev.map((a) =>
        a.id === albumId && a.viewer
          ? { ...a, viewer: { ...a.viewer, ...viewer } }
          : a,
      ),
    );
  }

  async function run(
    albumId: string,
    action: (token: string | null) => Promise<unknown>,
    fallback: string,
  ): Promise<boolean> {
    setPending((prev) => new Set(prev).add(albumId));
    setActionError(null);
    try {
      await action(await getToken());
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : fallback);
      return false;
    } finally {
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(albumId);
        return next;
      });
    }
  }

  function refresh() {
    try {
      router.refresh();
    } catch (err) {
      console.error("ArtistDiscography: router.refresh() threw", err);
    }
  }

  async function toggleSave(album: ArtistAlbum) {
    const saved = album.viewer?.wantToListenId ?? null;
    // Optimistic: a placeholder id marks it saved until the server answers.
    patch(album.id, { wantToListenId: saved ? null : "pending" });
    const ok = await run(
      album.id,
      (token) =>
        saved
          ? unmarkWantToListen(token, album.id)
          : markWantToListen(token, album.id),
      "Could not update your queue.",
    );
    if (ok) refresh();
    else patch(album.id, { wantToListenId: saved });
  }

  async function logListen(album: ArtistAlbum) {
    const ok = await run(
      album.id,
      (token) => markListened(token, album.id),
      "Could not mark this album as listened.",
    );
    if (ok) setRating(album.id);
  }

  async function finishListen(albumId: string, score: number | null) {
    if (score !== null) {
      const ok = await run(
        albumId,
        (token) => rateAlbum(token, albumId, score),
        "Could not save your rating.",
      );
      if (!ok) return;
    }
    patch(
      albumId,
      score === null ? { resolved: true } : { resolved: true, score },
    );
    setRating(null);
    refresh();
  }

  const emptyCopy = FILTERS.find((f) => f.value === filter)!.empty;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {signedIn ? (
          <div
            role="group"
            aria-label="Filter albums"
            className="flex flex-wrap gap-1"
          >
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={filter === f.value}
                onClick={() => changeView(sort, f.value)}
                className={cn(
                  "rounded-full px-3 py-1.5 text-sm transition-colors motion-reduce:transition-none",
                  filter === f.value
                    ? "bg-coda-subtle font-medium text-coda"
                    : "text-text-secondary hover:text-text-primary",
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        ) : (
          <span />
        )}
        <label className="flex items-center gap-2 text-sm text-text-secondary">
          Sort
          <select
            value={sort}
            onChange={(e) =>
              changeView(e.target.value as ArtistAlbumSort, filter)
            }
            className="rounded-md border border-border-subtle bg-surface-1 px-2 py-1.5 text-sm text-text-primary"
          >
            {sorts.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {actionError ? (
        <p role="alert" className="text-sm text-danger">
          {actionError}
        </p>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="flex items-center gap-3 text-sm text-danger"
        >
          Could not load these albums.
          <button
            type="button"
            className={ICON_ACTION}
            onClick={() => void load(sort, filter, null)}
          >
            Try again
          </button>
        </div>
      ) : items.length === 0 && !loading ? (
        <p className="py-8 text-sm text-text-secondary">{emptyCopy}</p>
      ) : (
        <ul
          aria-busy={loading}
          className={cn(
            "grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-5",
            loading && "opacity-60",
          )}
        >
          {items.map((album) => (
            <li key={album.id} className="flex flex-col gap-2">
              <Link
                href={`/albums/${album.id}`}
                className="group flex flex-col gap-2 rounded-card focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
              >
                {album.coverUrl ? (
                  <img
                    src={album.coverUrl}
                    alt=""
                    width={176}
                    height={176}
                    loading="lazy"
                    className="aspect-square w-full rounded-card object-cover transition-transform duration-200 group-hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="flex aspect-square w-full items-center justify-center rounded-card bg-surface-2 text-3xl font-semibold text-text-tertiary"
                  >
                    {album.title.charAt(0).toUpperCase()}
                  </span>
                )}
                <span className="truncate text-sm font-medium text-text-primary group-hover:underline">
                  {album.title}
                </span>
              </Link>
              <AlbumMeta album={album} />
              {album.viewer && !album.viewer.resolved ? (
                rating === album.id ? (
                  <RateAfterListen
                    pending={pending.has(album.id)}
                    onRate={(score) => void finishListen(album.id, score)}
                    onSkip={() => void finishListen(album.id, null)}
                  />
                ) : (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      className={ICON_ACTION}
                      aria-pressed={album.viewer.wantToListenId !== null}
                      aria-label={`${album.viewer.wantToListenId ? "Saved" : "Save"} ${album.title}`}
                      disabled={pending.has(album.id)}
                      onClick={() => void toggleSave(album)}
                    >
                      {album.viewer.wantToListenId ? (
                        <BookmarkCheck
                          aria-hidden="true"
                          className="size-4 text-coda"
                        />
                      ) : (
                        <Bookmark aria-hidden="true" className="size-4" />
                      )}
                      {album.viewer.wantToListenId ? "Saved" : "Save"}
                    </button>
                    <button
                      type="button"
                      className={ICON_ACTION}
                      aria-label={`Mark ${album.title} as listened`}
                      disabled={pending.has(album.id)}
                      onClick={() => void logListen(album)}
                    >
                      <Check aria-hidden="true" className="size-4" />
                    </button>
                  </div>
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {nextCursor && !loadError ? (
        <button
          type="button"
          disabled={loading}
          onClick={() => void load(sort, filter, nextCursor)}
          className={cn(
            buttonVariants({ variant: "secondary", size: "sm" }),
            "self-center",
          )}
        >
          Show more
          <span className="sr-only">
            {" "}
            ({items.length} of {total})
          </span>
        </button>
      ) : null}
    </div>
  );
}

function AlbumMeta({ album }: { album: ArtistAlbum }) {
  const v = album.viewer;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-tertiary">
      {album.releaseYear ? <span>{album.releaseYear}</span> : null}
      {album.average !== null ? (
        <span className="tabular-nums">
          <span className="sr-only">Average </span>
          {album.average.toFixed(1)}
        </span>
      ) : null}
      {v?.score != null ? (
        <span
          aria-label={`Your rating: ${v.score} out of 10`}
          className="font-semibold tabular-nums text-coda"
        >
          You {v.score}
        </span>
      ) : v?.resolved ? (
        <span className="font-medium text-coda">Listened</span>
      ) : null}
    </p>
  );
}
