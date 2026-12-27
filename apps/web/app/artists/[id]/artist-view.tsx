import type { ReactNode } from "react";
import Link from "next/link";
import type { ArtistDetail, ArtistReview } from "@coda/types";

interface ArtistViewProps {
  artist: ArtistDetail;
  /** The discography island, rendered below the top-rated row. */
  children?: ReactNode;
  /** Shown under the header, e.g. the sign-in prompt for anonymous visitors. */
  headerAction?: ReactNode;
}

const formatScore = (score: number) => score.toFixed(1);

/**
 * Presentational artist page (container/presentational split): pure and
 * synchronous, so it renders in a unit test. Every section renders only when
 * the catalog has data for it; nothing is synthesized.
 */
export function ArtistView({
  artist,
  children,
  headerAction,
}: ArtistViewProps) {
  const reviews = mergeReviews(artist);
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-12 px-5 py-10 sm:px-8 sm:py-14">
      <header className="flex flex-col gap-6 sm:flex-row sm:items-end sm:gap-8">
        <ArtistPortrait artist={artist} />
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-coda">
            Artist
          </p>
          <h1 className="text-4xl font-semibold leading-[1.05] tracking-tight text-balance text-text-primary sm:text-6xl">
            {artist.name}
          </h1>
          <p className="text-sm text-text-secondary">
            {[
              artist.genres.map((g) => g.name).join(" · "),
              artist.albumCount > 0
                ? `${artist.albumCount} ${artist.albumCount === 1 ? "album" : "albums"}`
                : "",
            ]
              .filter(Boolean)
              .map((part, i) => (
                <span key={part}>
                  {i > 0 ? <span aria-hidden="true"> — </span> : null}
                  {part}
                </span>
              ))}
          </p>
          <ViewerStats artist={artist} />
          {headerAction ? <div className="pt-1">{headerAction}</div> : null}
        </div>
      </header>

      {artist.topRated.length > 0 ? (
        <section aria-labelledby="top-rated" className="flex flex-col gap-4">
          <h2
            id="top-rated"
            className="text-sm font-semibold uppercase tracking-wide text-text-secondary"
          >
            Top rated on Coda
          </h2>
          <ol className="-mx-5 flex snap-x gap-4 overflow-x-auto px-5 pb-2 sm:mx-0 sm:grid sm:grid-cols-5 sm:overflow-visible sm:px-0">
            {artist.topRated.map((album, i) => (
              <li key={album.id} className="w-36 shrink-0 snap-start sm:w-auto">
                <Link
                  href={`/albums/${album.id}`}
                  className="group flex flex-col gap-2 rounded-card focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
                >
                  <Cover url={album.coverUrl} title={album.title} />
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-medium text-text-primary group-hover:underline">
                      <span className="sr-only">{i + 1}. </span>
                      {album.title}
                    </span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums text-coda">
                      {formatScore(album.average)}
                    </span>
                  </span>
                  <span className="text-xs text-text-tertiary">
                    {album.releaseYear ?? ""}
                    {album.releaseYear ? " · " : ""}
                    {album.ratingCount} ratings
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {children ? (
        <section aria-labelledby="discography" className="flex flex-col gap-4">
          <h2
            id="discography"
            className="text-sm font-semibold uppercase tracking-wide text-text-secondary"
          >
            Discography
          </h2>
          {children}
        </section>
      ) : null}

      {reviews.length > 0 ? (
        <section
          aria-labelledby="artist-reviews"
          className="flex flex-col gap-6"
        >
          <h2
            id="artist-reviews"
            className="text-sm font-semibold uppercase tracking-wide text-text-secondary"
          >
            Reviews
          </h2>
          <div className="grid gap-8 sm:grid-cols-3">
            {reviews.map(({ review, following }) => (
              <article
                key={review.id}
                className="flex flex-col gap-3 border-l-2 border-coda-muted pl-4"
              >
                <p className="text-xs text-text-tertiary">
                  <span className="font-medium text-text-secondary">
                    {review.author.displayName || review.author.username}
                  </span>
                  {following ? (
                    <span className="text-coda"> · you follow</span>
                  ) : null}
                  {" on "}
                  <Link
                    href={`/albums/${review.album.id}`}
                    className="underline-offset-2 hover:underline"
                  >
                    {review.album.title}
                  </Link>
                  <span className="tabular-nums"> · {review.score}/10</span>
                </p>
                <blockquote className="line-clamp-5 font-serif text-base leading-relaxed text-text-primary">
                  {review.body}
                </blockquote>
                <Link
                  href={`/reviews/${review.id}`}
                  className="text-xs font-medium text-coda underline-offset-2 hover:underline"
                >
                  Read review
                  <span className="sr-only">
                    {" "}
                    by {review.author.displayName || review.author.username}
                  </span>
                </Link>
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </main>
  );
}

function ArtistPortrait({ artist }: { artist: ArtistDetail }) {
  const frame =
    "size-40 shrink-0 overflow-hidden rounded-full bg-surface-2 sm:size-52";
  if (artist.imageUrl) {
    return (
      // Remote catalog image; next/image remote patterns are not configured.
      <img
        src={artist.imageUrl}
        alt={artist.name}
        width={208}
        height={208}
        className={`${frame} object-cover`}
      />
    );
  }
  if (artist.coverMosaic.length === 0) return null;
  const covers = artist.coverMosaic;
  return (
    <div
      data-testid="artist-mosaic"
      aria-hidden="true"
      className={`${frame} grid ${covers.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}
    >
      {covers.map((url, i) => (
        <img
          key={url}
          src={url}
          alt=""
          className={`size-full object-cover ${covers.length === 3 && i === 0 ? "row-span-2" : ""}`}
        />
      ))}
    </div>
  );
}

function ViewerStats({ artist }: { artist: ArtistDetail }) {
  const v = artist.viewer;
  if (!v || (v.listenedCount === 0 && v.savedCount === 0)) return null;
  const parts = [
    `${v.listenedCount} of ${artist.albumCount} listened`,
    v.averageScore !== null ? `${formatScore(v.averageScore)} average` : null,
    v.savedCount > 0 ? `${v.savedCount} in your queue` : null,
  ].filter((p): p is string => p !== null);
  return (
    <p data-testid="artist-stats" className="text-sm text-text-primary">
      <span className="font-medium text-coda">You · </span>
      {parts.join(" · ")}
      {v.favoriteAlbum ? (
        <>
          {" · favorite "}
          <Link
            href={`/albums/${v.favoriteAlbum.id}`}
            className="font-medium underline-offset-2 hover:underline"
          >
            {v.favoriteAlbum.title}
          </Link>
        </>
      ) : null}
    </p>
  );
}

function Cover({ url, title }: { url: string | null; title: string }) {
  return url ? (
    <img
      src={url}
      alt=""
      width={176}
      height={176}
      className="aspect-square w-full rounded-card object-cover transition-transform duration-200 group-hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0"
    />
  ) : (
    <span
      aria-hidden="true"
      className="flex aspect-square w-full items-center justify-center rounded-card bg-surface-2 text-3xl font-semibold text-text-tertiary"
    >
      {title.charAt(0).toUpperCase()}
    </span>
  );
}

/** Followed users' reviews first, then community ones, deduplicated, max 3. */
function mergeReviews(
  artist: ArtistDetail,
): { review: ArtistReview; following: boolean }[] {
  const following = artist.viewer?.followingReviews ?? [];
  const seen = new Set(following.map((r) => r.id));
  return [
    ...following.map((review) => ({ review, following: true })),
    ...artist.featuredReviews
      .filter((r) => !seen.has(r.id))
      .map((review) => ({ review, following: false })),
  ].slice(0, 3);
}
