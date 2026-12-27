// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { PopularReviewsSection } from "../app/_landing/popular-reviews-section";
import { TrendingSection } from "../app/_landing/trending-section";
import { ActivityFeed } from "../app/activity/activity-feed";
import { FeedList } from "../app/feed/feed-list";
import { ListeningQueue } from "../app/home/listening-queue";
import { PopularRow } from "../app/home/popular-row";
import { Recommendations } from "../app/home/recommendations";
import { RightSidebar } from "../app/home/right-sidebar";
import { ListDetailView } from "../app/lists/[id]/list-detail";
import { ReviewDetailView } from "../app/reviews/[id]/review-detail";
import { SearchResults } from "../app/search/search-results";
import { WantToListenSection } from "../app/u/[username]/want-to-listen-section";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ getToken: vi.fn().mockResolvedValue("test-token") }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../lib/events", () => ({ trackEvents: vi.fn() }));

afterEach(() => {
  cleanup();
});

const NAME = "Radiohead";
const DATE = "2026-07-01T00:00:00.000Z";
const AUTHOR = { username: "thom", displayName: "Thom", avatarUrl: null };

function album(primaryArtistId: string | null) {
  return {
    id: "album-1",
    title: "Kid A",
    coverUrl: null,
    releaseYear: 2000,
    primaryArtistName: NAME,
    primaryArtistId,
  };
}

function activityItem(primaryArtistId: string | null) {
  return {
    id: "ev-1",
    type: "LISTEN" as const,
    occurredAt: DATE,
    album: album(primaryArtistId),
    score: null,
    reviewBody: null,
    reviewId: null,
    reviewLikeCount: null,
    reviewCommentCount: null,
  };
}

function entry(primaryArtistId: string | null) {
  return {
    id: "w-1",
    albumId: "album-1",
    createdAt: DATE,
    album: album(primaryArtistId),
  };
}

/** Every surface that names an artist, rendered for one album. */
const SURFACES: [string, (artistId: string | null) => ReactElement][] = [
  [
    "feed",
    (id) => <FeedList items={[{ ...activityItem(id), actor: AUTHOR }]} />,
  ],
  ["activity", (id) => <ActivityFeed items={[activityItem(id)]} />],
  ["popular row", (id) => <PopularRow albums={[album(id)]} />],
  [
    "listening queue",
    (id) => <ListeningQueue entries={[entry(id)]} seeAllHref="/u/thom" />,
  ],
  [
    "recommendations",
    (id) => (
      <Recommendations
        result={{
          kind: "loaded",
          status: "ok",
          items: [
            {
              id: "rec-1",
              // The contract requires an id; null still has to degrade safely.
              album: { ...album(id), primaryArtistId: id as string },
              score: 1,
              reason: { topGenre: null, matchedArtist: false },
            },
          ],
        }}
      />
    ),
  ],
  ["recently logged", (id) => <RightSidebar recentLogs={[activityItem(id)]} />],
  [
    "search albums",
    (id) => (
      <SearchResults
        albumsHeading="Albums"
        albums={[album(id)]}
        emptyMessage="nothing"
      />
    ),
  ],
  ["landing trending", (id) => <TrendingSection albums={[album(id)]} />],
  [
    "landing reviews",
    (id) => (
      <PopularReviewsSection
        reviews={[
          {
            id: "review-1",
            body: "A slow burn.",
            isSpoiler: false,
            score: 9,
            createdAt: DATE,
            album: album(id),
            author: AUTHOR,
            likeCount: 0,
            commentCount: 0,
          },
        ]}
      />
    ),
  ],
  [
    "list detail",
    (id) => (
      <ListDetailView
        isOwner={false}
        list={{
          id: "list-1",
          userId: "user-1",
          title: "Best",
          description: null,
          isRanked: true,
          isPublic: true,
          createdAt: DATE,
          updatedAt: DATE,
          items: [{ id: "i-1", position: 1, note: null, album: album(id) }],
          likeCount: 0,
          viewerHasLiked: false,
        }}
      />
    ),
  ],
  [
    "review detail",
    (id) => (
      <ReviewDetailView
        review={{
          id: "review-1",
          body: "A slow burn.",
          isSpoiler: false,
          createdAt: DATE,
          updatedAt: DATE,
          album: album(id),
          author: AUTHOR,
          likeCount: 0,
          commentCount: 0,
          comments: [],
          viewer: { hasLiked: false, canInteract: false },
        }}
      />
    ),
  ],
  [
    "want to listen",
    (id) => <WantToListenSection entries={[entry(id)]} isOwnProfile={false} />,
  ],
];

describe.each(SURFACES)("artist name on %s", (_surface, renderSurface) => {
  it("links to the artist page, outside any other link", () => {
    const { container } = render(renderSurface("artist-1"));

    const link = screen.getByRole("link", { name: NAME });
    expect(link.getAttribute("href")).toBe("/artists/artist-1");
    expect(link.parentElement?.closest("a")).toBeNull();
    expect(container.querySelector("a a")).toBeNull();
  });

  it("stays plain text when there is no artist id", () => {
    const { container } = render(renderSurface(null));

    expect(screen.getByText(NAME, { exact: false })).toBeTruthy();
    expect(container.querySelector('a[href^="/artists/"]')).toBeNull();
  });
});
