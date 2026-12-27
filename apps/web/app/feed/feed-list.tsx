import Link from "next/link";
import { RatingScale } from "@coda/ui";
import type { FeedItem } from "../../lib/feed";
import { ArtistLink } from "../artists/artist-link";
import {
  commentCountLabel,
  likeCountLabel,
  reviewPath,
} from "../../lib/reviews";

interface FeedListProps {
  items: FeedItem[];
}

/** Max characters of a review body shown in the feed before truncating. */
const REVIEW_SNIPPET_LENGTH = 80;

/**
 * Truncates a review body to a short feed snippet, or `null` when there is no
 * body to show (a stranded REVIEW event whose `Review` row was deleted, or an
 * empty/whitespace-only body).
 */
function reviewSnippet(reviewBody: string | null): string | null {
  if (!reviewBody) {
    return null;
  }
  const trimmed = reviewBody.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length <= REVIEW_SNIPPET_LENGTH) {
    return trimmed;
  }
  return `${trimmed.slice(0, REVIEW_SNIPPET_LENGTH).trimEnd()}...`;
}

/** Human-readable verb for a feed item, orphan-safe for a null score. */
function feedLabel(item: FeedItem): string {
  switch (item.type) {
    case "LISTEN":
      return "Listened to";
    case "RATING":
      // A stranded RATING event whose rating was deleted may carry no score
      // snapshot — fall back to the bare verb rather than rendering "null/10".
      return item.score === null ? "Rated" : `Rated ${item.score}/10`;
    case "REVIEW": {
      // A stranded REVIEW event whose Review row was deleted degrades to the
      // bare verb (reviewBody is null), same orphan-safe posture as RATING.
      const snippet = reviewSnippet(item.reviewBody);
      return snippet ? `Reviewed — "${snippet}"` : "Reviewed";
    }
    default:
      return "Tracked";
  }
}

/**
 * Display name for a feed actor, degrading to their `@username` when the profile
 * carries no display name (the API's `FeedActor` degrades a missing profile to
 * empty strings rather than throwing — mirror that orphan-safe posture here).
 */
function actorName(item: FeedItem): string {
  const displayName = item.actor.displayName.trim();
  return displayName.length > 0 ? displayName : `@${item.actor.username}`;
}

/**
 * The review link + like/comment counts for one feed item, or `null` when the
 * event has no review to link to (a LISTEN/RATING event, or a stranded REVIEW
 * event whose `Review` row was deleted).
 *
 * `reviewId` is the ONLY gate. The counts are read with `?? 0` purely as
 * defensive degradation — the API guarantees they are non-null whenever
 * `reviewId` is — because `0` is a real count meaning "nobody has reacted yet"
 * and must never be mistaken for "there is no review".
 *
 * Rendered as a SIBLING of the album link, never inside it: the card already
 * wraps its body in an `<a href="/albums/…">` (and the actor name in a second
 * `<a href="/u/…">`), and a nested `<a>` is invalid HTML that React reports as a
 * hydration error. The labels come from `lib/reviews.ts` rather than being
 * re-derived here — these are review counts, so the reviews module owns their
 * copy. Kept in lockstep with `ActivityFeed`'s twin, exactly as `reviewSnippet`
 * and the label helpers above already are.
 */
function ReviewCounts({ item }: { item: FeedItem }) {
  if (item.reviewId === null) {
    return null;
  }

  return (
    <Link
      href={reviewPath(item.reviewId)}
      className="flex w-fit items-center gap-2 text-xs text-text-secondary hover:underline"
      data-testid="feed-review-link"
    >
      <span className="font-medium">View review</span>
      <span aria-hidden="true">·</span>
      <span>{likeCountLabel(item.reviewLikeCount ?? 0)}</span>
      <span aria-hidden="true">·</span>
      <span>{commentCountLabel(item.reviewCommentCount ?? 0)}</span>
    </Link>
  );
}

/**
 * Presentational followed-activity feed (container/presentational split): a pure,
 * synchronous component with no data-fetching or auth concerns, so it renders in a
 * plain unit test — the same pattern as `ActivityFeed`. The server page fetches
 * the cursor-paginated page and passes the items here. Unlike the personal
 * activity stream, each entry is attributed to its `actor` (the followed user who
 * produced the event), whose name links to their profile (`/u/[username]`); the
 * album links to its detail page (`/albums/[id]`), and a REVIEW entry
 * additionally links to `/reviews/[id]` with its counts (see
 * {@link ReviewCounts}). An empty feed renders an explicit "follow people" empty
 * state rather than a blank page.
 */
export function FeedList({ items }: FeedListProps) {
  if (items.length === 0) {
    return (
      <p className="text-sm italic opacity-60" data-testid="feed-empty">
        Your feed is empty. Follow people to see what they listen to, rate, and
        review here.
      </p>
    );
  }

  return (
    <ul className="flex flex-col divide-y divide-border-subtle">
      {items.map((item) => (
        <li key={item.id} className="flex flex-col gap-1 py-3">
          <Link
            href={`/u/${item.actor.username}`}
            className="flex w-fit items-center gap-1.5 text-xs font-medium text-text-secondary hover:underline"
          >
            {item.actor.avatarUrl ? (
              // Remote avatar rendered with a plain <img>; next/image
              // remote-pattern config is deferred (same as the profile page).
              <img
                src={item.actor.avatarUrl}
                alt=""
                className="h-5 w-5 rounded-full object-cover"
                data-testid="feed-actor-avatar"
              />
            ) : (
              <span
                className="flex h-5 w-5 items-center justify-center rounded-full bg-surface-2 text-[10px] font-semibold text-text-secondary"
                data-testid="feed-actor-avatar-placeholder"
                aria-hidden="true"
              >
                {actorName(item).charAt(0).toUpperCase()}
              </span>
            )}
            {actorName(item)}
          </Link>
          <div className="flex items-center gap-4">
            <div className="relative flex flex-1 items-center gap-4">
              {item.album.coverUrl ? (
                // Remote cover art rendered with a plain <img>; next/image
                // remote-pattern config is deferred (same as the activity feed).
                <img
                  src={item.album.coverUrl}
                  alt=""
                  className="h-14 w-14 rounded-artwork object-cover"
                  data-testid="feed-cover"
                />
              ) : (
                <div
                  className="flex h-14 w-14 items-center justify-center rounded-artwork bg-surface-2 text-lg font-semibold text-text-secondary"
                  data-testid="feed-cover-placeholder"
                  aria-hidden="true"
                >
                  {item.album.title.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="flex flex-col gap-0.5">
                {item.type === "RATING" && item.score !== null ? (
                  <span className="flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                    <span>Rated</span>
                    <RatingScale
                      value={item.score}
                      variant="other"
                      size="sm"
                      showValue={false}
                    />
                  </span>
                ) : (
                  <span className="text-sm font-medium text-text-secondary">
                    {feedLabel(item)}
                  </span>
                )}
                {/* Stretched over the row, so the whole body opens the album. */}
                <Link
                  href={`/albums/${item.album.id}`}
                  className="text-sm font-semibold after:absolute after:inset-0"
                >
                  {item.album.title}
                </Link>
                <ArtistLink
                  id={item.album.primaryArtistId ?? null}
                  name={item.album.primaryArtistName}
                  className="w-fit text-xs opacity-70 [&[href]]:relative [&[href]]:z-10"
                />
              </div>
            </div>
            <time
              dateTime={item.occurredAt}
              className="ml-auto shrink-0 self-start text-xs tabular-nums opacity-50"
            >
              {item.occurredAt.slice(0, 10)}
            </time>
          </div>
          <ReviewCounts item={item} />
        </li>
      ))}
    </ul>
  );
}
