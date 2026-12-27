// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ArtistDetail } from "@coda/types";
import { ArtistView } from "../app/artists/[id]/artist-view";

afterEach(cleanup);

const base: ArtistDetail = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Travis Scott",
  imageUrl: null,
  genres: [],
  albumCount: 0,
  coverMosaic: [],
  topRated: [],
  featuredReviews: [],
  viewer: null,
};
const albumId = (n: number) => `33333333-3333-4333-8333-00000000000${n}`;
const review = (n: number, body: string) => ({
  id: `44444444-4444-4444-8444-00000000000${n}`,
  body,
  score: 9,
  createdAt: "2026-01-01T00:00:00.000Z",
  likeCount: 3,
  album: { id: albumId(1), title: "Rodeo", coverUrl: null },
  author: { username: "ana", displayName: "Ana", avatarUrl: null },
});

describe("ArtistView", () => {
  it("renders only the name for an artist with no optional data", () => {
    render(<ArtistView artist={base} />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Travis Scott" }),
    ).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("region", { name: /top rated/i })).toBeNull();
    expect(screen.queryByRole("region", { name: /reviews/i })).toBeNull();
    expect(screen.queryByTestId("artist-stats")).toBeNull();
  });

  it("uses the artist image when present", () => {
    render(<ArtistView artist={{ ...base, imageUrl: "https://img/a.jpg" }} />);
    expect(
      screen.getByRole("img", { name: "Travis Scott" }).getAttribute("src"),
    ).toBe("https://img/a.jpg");
  });

  it("falls back to a decorative cover mosaic without an image", () => {
    render(
      <ArtistView
        artist={{
          ...base,
          coverMosaic: ["https://c/1.jpg", "https://c/2.jpg"],
        }}
      />,
    );
    const mosaic = screen.getByTestId("artist-mosaic");
    expect(mosaic.getAttribute("aria-hidden")).toBe("true");
    expect(mosaic.querySelectorAll("img")).toHaveLength(2);
  });

  it("shows genres and the album count", () => {
    render(
      <ArtistView
        artist={{
          ...base,
          albumCount: 3,
          genres: [
            { slug: "rap", name: "Rap" },
            { slug: "trap", name: "Trap" },
          ],
        }}
      />,
    );
    expect(screen.getByText("Rap · Trap")).toBeTruthy();
    expect(screen.getByText("3 albums")).toBeTruthy();
  });

  it("links top rated albums to their detail page", () => {
    render(
      <ArtistView
        artist={{
          ...base,
          topRated: [
            {
              id: albumId(1),
              title: "Rodeo",
              coverUrl: null,
              releaseYear: 2015,
              average: 8.46,
              ratingCount: 3,
            },
          ],
        }}
      />,
    );
    const region = screen.getByRole("region", { name: /top rated/i });
    const link = within(region).getByRole("link", { name: /Rodeo/ });
    expect(link.getAttribute("href")).toBe(`/albums/${albumId(1)}`);
    expect(within(region).getByText("8.5")).toBeTruthy();
  });

  it("shows the viewer's relationship only when they have activity", () => {
    const viewer = {
      listenedCount: 0,
      ratedCount: 0,
      averageScore: null,
      savedCount: 0,
      favoriteAlbum: null,
      followingReviews: [],
    };
    const { rerender } = render(
      <ArtistView artist={{ ...base, albumCount: 8, viewer }} />,
    );
    expect(screen.queryByTestId("artist-stats")).toBeNull();
    rerender(
      <ArtistView
        artist={{
          ...base,
          albumCount: 8,
          viewer: {
            ...viewer,
            listenedCount: 5,
            ratedCount: 4,
            averageScore: 8.375,
            savedCount: 2,
            favoriteAlbum: { id: albumId(2), title: "Astroworld", score: 10 },
          },
        }}
      />,
    );
    const stats = screen.getByTestId("artist-stats");
    expect(stats.textContent).toContain("5 of 8 listened");
    expect(stats.textContent).toContain("8.4 average");
    expect(stats.textContent).toContain("2 in your queue");
    expect(
      within(stats)
        .getByRole("link", { name: /Astroworld/ })
        .getAttribute("href"),
    ).toBe(`/albums/${albumId(2)}`);
  });

  it("lists followed users' reviews before community reviews, without duplicates", () => {
    const friend = review(1, "From a friend");
    const community = review(2, "From the community");
    render(
      <ArtistView
        artist={{
          ...base,
          featuredReviews: [community, friend],
          viewer: {
            listenedCount: 0,
            ratedCount: 0,
            averageScore: null,
            savedCount: 0,
            favoriteAlbum: null,
            followingReviews: [friend],
          },
        }}
      />,
    );
    const region = screen.getByRole("region", { name: /reviews/i });
    const quotes = within(region).getAllByRole("article");
    expect(quotes.map((q) => q.textContent)).toEqual([
      expect.stringContaining("From a friend"),
      expect.stringContaining("From the community"),
    ]);
    expect(within(quotes[0]!).getByText(/you follow/i)).toBeTruthy();
    expect(
      within(quotes[0]!)
        .getByRole("link", { name: /Read review/i })
        .getAttribute("href"),
    ).toBe(`/reviews/${friend.id}`);
  });

  it("renders children (the discography island) in its own slot", () => {
    render(
      <ArtistView artist={base}>
        <div data-testid="discography" />
      </ArtistView>,
    );
    expect(screen.getByTestId("discography")).toBeTruthy();
  });
});
