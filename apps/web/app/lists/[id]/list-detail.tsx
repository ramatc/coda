import type { ReactNode } from "react";
import Link from "next/link";
import {
  albumCountLabel,
  EMPTY_LIST_MESSAGE,
  type ListDetail,
  type ListItem,
} from "../../../lib/lists";
import { ArtistLink } from "../../artists/artist-link";

interface ListDetailViewProps {
  list: ListDetail;
  /** Whether the viewer owns this list — drives the owner-vs-visitor render. */
  isOwner: boolean;
  /**
   * True when the server page could not resolve the viewer's own local user id
   * (a transient `GET /profile` failure), so `isOwner` is a fail-safe `false`
   * rather than a definitive answer. Surfaced as a visible notice so a real
   * owner hit by a transient error sees WHY their controls are missing, instead
   * of the page silently looking like a read-only visitor view.
   */
  ownershipUnverified?: boolean;
  /**
   * The owner-only edit and delete islands, rendered under the header. Handed
   * down unconditionally like {@link ListDetailViewProps.children} and gated on
   * `isOwner` here, so ownership is decided in exactly ONE place — a visitor
   * never receives controls the API would reject anyway.
   */
  ownerActions?: ReactNode;
  /**
   * The like island, rendered in the header UNCONDITIONALLY — the one slot on
   * this view that is NOT gated on `isOwner`, and deliberately so: the API gates
   * likes on READ visibility rather than ownership, so an owner may like their
   * own list and every viewer who can see the list may like it. Gating it here
   * would silently withhold a control the API would happily accept.
   *
   * The island owns its own anonymous branch (a sign-in prompt), like its
   * `/reviews/[id]` twin, since this page is public.
   */
  likeAction?: ReactNode;
  /**
   * The owner-only reorder island. Rendered IN PLACE OF the read-only item list
   * (never alongside it), and only for the owner — the server page hands it
   * down unconditionally, the same way `/u/[username]` hands down its
   * owner-only avatar island.
   */
  children?: ReactNode;
}

/**
 * Presentational list detail (container/presentational split): a pure,
 * synchronous component with no data-fetching or auth concerns, so it renders in
 * a plain unit test. The async server page resolves the list plus the viewer's
 * ownership and composes this with the owner's reorder island.
 *
 * A visitor gets a static, read-only rendering of the same items. The `Private`
 * marker is surfaced only to the owner — every other viewer gets a 404 for a
 * private list, so there is no case where a visitor could see it.
 */
export function ListDetailView({
  list,
  isOwner,
  ownershipUnverified,
  ownerActions,
  likeAction,
  children,
}: ListDetailViewProps) {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-8 px-6 py-12">
      {ownershipUnverified ? (
        <p className="text-sm text-danger" role="alert">
          Some features may be unavailable right now — refresh to retry.
        </p>
      ) : null}

      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold">{list.title}</h1>
        <p className="text-sm opacity-70" data-testid="list-summary">
          <span>{list.isRanked ? "Ranked" : "Unranked"}</span>
          <span> · </span>
          <span>{albumCountLabel(list.items.length)}</span>
          {isOwner && !list.isPublic ? (
            <>
              <span> · </span>
              <span>Private</span>
            </>
          ) : null}
        </p>
        {list.description ? (
          <p className="whitespace-pre-line text-base">{list.description}</p>
        ) : (
          <p className="text-sm italic opacity-50">No description yet.</p>
        )}
        {likeAction}
      </header>

      {isOwner && ownerActions ? (
        <section
          aria-label="List settings"
          className="flex flex-wrap items-start gap-3"
        >
          {ownerActions}
        </section>
      ) : null}

      <section aria-label="List items">
        {isOwner && children ? children : <ReadOnlyItems items={list.items} />}
      </section>
    </main>
  );
}

/**
 * The visitor's static rendering of a list's items. Ordinals come from the
 * array index rather than the stored `position` so the numbering a visitor sees
 * matches the owner's optimistically-renumbered island exactly — the API keeps
 * `position` contiguous, so the two agree, and the index never shows a gap if
 * they ever disagree.
 */
function ReadOnlyItems({ items }: { items: ListItem[] }) {
  if (items.length === 0) {
    return <p className="text-sm italic opacity-50">{EMPTY_LIST_MESSAGE}</p>;
  }

  return (
    <ol className="flex flex-col divide-y divide-border-subtle">
      {items.map((item, index) => (
        <li key={item.id} className="flex items-center gap-3 py-2 text-sm">
          <span className="w-8 shrink-0 text-right tabular-nums opacity-50">
            {index + 1}.
          </span>
          <span className="flex flex-1 flex-col">
            <Link href={`/albums/${item.album.id}`} className="font-medium">
              {item.album.title}
            </Link>
            <ArtistLink
              id={item.album.primaryArtistId ?? null}
              name={item.album.primaryArtistName}
              className="w-fit opacity-70"
            />
            {item.note ? (
              <span className="text-xs italic opacity-60">{item.note}</span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}
