import Link from "next/link";
import type { CircleItem } from "../../lib/circle";
import { albumHref } from "../../lib/search";
import { ArtistLink } from "../artists/artist-link";

interface CircleRowProps {
  items: CircleItem[];
}

/**
 * "From your circle" on `/home`: albums the viewer has not heard that people
 * they follow rated highly, each naming one of them and their score. Renders
 * NOTHING when empty, like the listening queue. Same card layout as
 * {@link PopularRow}.
 */
export function CircleRow({ items }: CircleRowProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <section aria-label="From your circle" className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-text-secondary">
        From your circle
      </h2>
      <ul className="scrollbar-hide flex gap-4 overflow-x-auto pb-1 lg:grid lg:grid-cols-6 lg:gap-5 lg:overflow-visible lg:pb-0">
        {items.map(({ album, recommender, recommenderCount }) => (
          <li
            key={album.id}
            className="flex w-36 shrink-0 flex-col gap-2 lg:w-full"
          >
            <Link href={albumHref(album.id)} className="flex flex-col gap-2">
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
              id={album.primaryArtistId}
              name={album.primaryArtistName}
              className="line-clamp-1 w-fit max-w-full text-xs opacity-70"
            />
            <p className="text-xs text-text-secondary">
              <Link
                href={`/u/${recommender.username}`}
                className="font-medium text-text-primary hover:underline"
              >
                {recommender.displayName}
              </Link>
              {` rated it ${recommender.score}`}
              {recommenderCount > 1 ? `, +${recommenderCount - 1} more` : null}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
