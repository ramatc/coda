import { beforeEach, describe, expect, it } from "vitest";
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { artistAlbumsPageSchema, artistDetailSchema } from "@coda/types";
import { ArtistsService } from "../src/artists/artists.service.js";
import type { PrismaService } from "../src/prisma/prisma.service.js";

const ARTIST_ID = "22222222-2222-4222-8222-222222222222";
const UNKNOWN_ID = "99999999-9999-4999-8999-999999999999";
const VIEWER_CLERK = "clerk_viewer";
const VIEWER = "11111111-1111-4111-8111-111111111111";
const FRIEND = "11111111-1111-4111-8111-111111111112";
const STRANGER = "11111111-1111-4111-8111-111111111113";

function albumId(n: number): string {
  return `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
}

interface AlbumRow {
  id: string;
  title: string;
  coverUrl: string | null;
  releaseDate: Date | null;
  popularityScore: number;
  primaryArtistId: string;
  genres: { weight: number; genre: { slug: string; name: string } }[];
}
interface ReviewRow {
  id: string;
  userId: string;
  albumId: string;
  body: string;
  isSpoiler: boolean;
  createdAt: Date;
  likes: number;
}

/**
 * In-memory Prisma stand-in for the exact query shapes ArtistsService issues.
 * It counts calls so the spec can prove the query count does not grow with the
 * size of the discography (no N+1).
 */
function createFakePrisma() {
  const calls: Record<string, number> = {};
  const hit = (name: string) => {
    calls[name] = (calls[name] ?? 0) + 1;
  };
  const artists = new Map<
    string,
    {
      id: string;
      name: string;
      imageUrl: string | null;
      spotifyId: string | null;
    }
  >();
  const users = new Map<string, string>();
  const profiles = new Map<
    string,
    { username: string; displayName: string; avatarUrl: string | null }
  >();
  const albums: AlbumRow[] = [];
  const ratings: { userId: string; albumId: string; score: number }[] = [];
  const listens: { userId: string; albumId: string }[] = [];
  const wants: { userId: string; albumId: string }[] = [];
  const follows: { followerId: string; followingId: string }[] = [];
  const reviews: ReviewRow[] = [];

  const inIds = (where: { albumId?: { in: string[] } }, id: string) =>
    !where.albumId || where.albumId.in.includes(id);

  const toReview = (r: ReviewRow) => {
    const album = albums.find((a) => a.id === r.albumId)!;
    const score = ratings.find(
      (x) => x.userId === r.userId && x.albumId === r.albumId,
    )!.score;
    return {
      id: r.id,
      body: r.body,
      createdAt: r.createdAt,
      rating: { score },
      album: { id: album.id, title: album.title, coverUrl: album.coverUrl },
      user: { profile: profiles.get(r.userId) ?? null },
      _count: { likes: r.likes },
    };
  };

  const client = {
    artist: {
      async findUnique(args: { where: { id: string } }) {
        hit("artist.findUnique");
        return artists.get(args.where.id) ?? null;
      },
    },
    album: {
      async findMany(args: { where: { primaryArtistId: string } }) {
        hit("album.findMany");
        return albums
          .filter((a) => a.primaryArtistId === args.where.primaryArtistId)
          .sort((a, b) => b.popularityScore - a.popularityScore)
          .map(
            ({
              id,
              title,
              coverUrl,
              releaseDate,
              genres,
              popularityScore,
            }) => ({
              id,
              title,
              coverUrl,
              releaseDate,
              genres,
              popularityScore,
            }),
          );
      },
    },
    rating: {
      async groupBy(args: { where: { albumId: { in: string[] } } }) {
        hit("rating.groupBy");
        const by = new Map<string, number[]>();
        for (const r of ratings) {
          if (!inIds(args.where, r.albumId)) continue;
          by.set(r.albumId, [...(by.get(r.albumId) ?? []), r.score]);
        }
        return [...by.entries()].map(([albumId, scores]) => ({
          albumId,
          _avg: { score: scores.reduce((s, x) => s + x, 0) / scores.length },
          _count: { _all: scores.length },
        }));
      },
      async findMany(args: {
        where: { userId: string; albumId: { in: string[] } };
      }) {
        hit("rating.findMany");
        return ratings
          .filter(
            (r) =>
              r.userId === args.where.userId && inIds(args.where, r.albumId),
          )
          .map((r) => ({ albumId: r.albumId, score: r.score }));
      },
    },
    user: {
      async findUnique(args: { where: { clerkUserId: string } }) {
        hit("user.findUnique");
        const id = users.get(args.where.clerkUserId);
        return id ? { id } : null;
      },
    },
    listen: {
      async findMany(args: {
        where: { userId: string; albumId: { in: string[] } };
      }) {
        hit("listen.findMany");
        return listens
          .filter(
            (l) =>
              l.userId === args.where.userId && inIds(args.where, l.albumId),
          )
          .map((l) => ({ albumId: l.albumId }));
      },
    },
    wantToListen: {
      async findMany(args: {
        where: { userId: string; albumId: { in: string[] } };
      }) {
        hit("wantToListen.findMany");
        return wants
          .filter(
            (w) =>
              w.userId === args.where.userId && inIds(args.where, w.albumId),
          )
          .map((w) => ({
            id: `55555555-5555-4555-8555-${w.albumId.slice(-12)}`,
            albumId: w.albumId,
          }));
      },
    },
    review: {
      async findMany(args: {
        where: {
          albumId: { in: string[] };
          isSpoiler: boolean;
          user?: { followers: { some: { followerId: string } } };
        };
        take: number;
      }) {
        hit("review.findMany");
        const follower = args.where.user?.followers.some.followerId;
        return reviews
          .filter((r) => inIds(args.where, r.albumId) && !r.isSpoiler)
          .filter(
            (r) =>
              follower === undefined ||
              follows.some(
                (f) => f.followerId === follower && f.followingId === r.userId,
              ),
          )
          .sort((a, b) =>
            follower === undefined
              ? b.likes - a.likes ||
                b.createdAt.getTime() - a.createdAt.getTime()
              : b.createdAt.getTime() - a.createdAt.getTime(),
          )
          .slice(0, args.take)
          .map(toReview);
      },
    },
  };

  return {
    prisma: { client } as unknown as PrismaService,
    calls,
    artists,
    users,
    profiles,
    albums,
    ratings,
    listens,
    wants,
    follows,
    reviews,
  };
}

function seedAlbum(
  fake: ReturnType<typeof createFakePrisma>,
  n: number,
  overrides: Partial<AlbumRow> = {},
) {
  fake.albums.push({
    id: albumId(n),
    title: `Album ${n}`,
    coverUrl: `https://img/${n}.jpg`,
    releaseDate: new Date(Date.UTC(2000 + n, 0, 1)),
    popularityScore: 100 - n,
    primaryArtistId: ARTIST_ID,
    genres: [],
    ...overrides,
  });
}

describe("ArtistsService.getArtist", () => {
  let fake: ReturnType<typeof createFakePrisma>;
  let service: ArtistsService;

  beforeEach(() => {
    fake = createFakePrisma();
    service = new ArtistsService(fake.prisma);
    fake.artists.set(ARTIST_ID, {
      id: ARTIST_ID,
      name: "Travis Scott",
      imageUrl: null,
      spotifyId: "sp1",
    });
    fake.users.set(VIEWER_CLERK, VIEWER);
    for (const id of [VIEWER, FRIEND, STRANGER]) {
      fake.profiles.set(id, {
        username: `u${id.slice(-1)}`,
        displayName: `U${id.slice(-1)}`,
        avatarUrl: null,
      });
    }
    fake.follows.push({ followerId: VIEWER, followingId: FRIEND });
  });

  it("rejects a malformed id with 400", async () => {
    await expect(service.getArtist(undefined, "nope")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("returns 404 for an unknown artist", async () => {
    await expect(
      service.getArtist(undefined, UNKNOWN_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("returns 404 for the shared Unknown Artist placeholder", async () => {
    fake.artists.set(UNKNOWN_ID, {
      id: UNKNOWN_ID,
      name: "Unknown Artist",
      imageUrl: null,
      spotifyId: "unknown",
    });
    await expect(
      service.getArtist(undefined, UNKNOWN_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("works for an artist with no albums, image or genres", async () => {
    const detail = await service.getArtist(undefined, ARTIST_ID);
    expect(artistDetailSchema.parse(detail)).toEqual({
      id: ARTIST_ID,
      name: "Travis Scott",
      imageUrl: null,
      genres: [],
      albumCount: 0,
      coverMosaic: [],
      topRated: [],
      featuredReviews: [],
      viewer: null,
    });
  });

  it("aggregates genres by album weight, top three", async () => {
    const g = (slug: string, weight: number) => ({
      weight,
      genre: { slug, name: slug.toUpperCase() },
    });
    seedAlbum(fake, 1, { genres: [g("rap", 1), g("trap", 0.5)] });
    seedAlbum(fake, 2, {
      genres: [g("rap", 1), g("psych", 0.9), g("pop", 0.2)],
    });
    const detail = await service.getArtist(undefined, ARTIST_ID);
    expect(detail.genres.map((x) => x.slug)).toEqual(["rap", "psych", "trap"]);
  });

  it("builds the cover mosaic from up to four real covers", async () => {
    for (let n = 1; n <= 6; n++)
      seedAlbum(fake, n, n === 2 ? { coverUrl: null } : {});
    const detail = await service.getArtist(undefined, ARTIST_ID);
    expect(detail.albumCount).toBe(6);
    expect(detail.coverMosaic).toEqual([
      "https://img/1.jpg",
      "https://img/3.jpg",
      "https://img/4.jpg",
      "https://img/5.jpg",
    ]);
  });

  it("top rated needs at least three ratings, ordered by average", async () => {
    seedAlbum(fake, 1);
    seedAlbum(fake, 2);
    seedAlbum(fake, 3);
    const rate = (n: number, scores: number[]) =>
      scores.forEach((score, i) =>
        fake.ratings.push({
          userId: `u-${n}-${i}`,
          albumId: albumId(n),
          score,
        }),
      );
    rate(1, [6, 6, 6]);
    rate(2, [9, 9, 10]);
    rate(3, [10, 10]); // only two ratings: excluded
    const detail = await service.getArtist(undefined, ARTIST_ID);
    expect(detail.topRated.map((a) => [a.id, a.ratingCount])).toEqual([
      [albumId(2), 3],
      [albumId(1), 3],
    ]);
    expect(detail.topRated[0]).toMatchObject({
      releaseYear: 2002,
      coverUrl: "https://img/2.jpg",
    });
  });

  it("features non-spoiler community reviews by likes, same for every caller", async () => {
    seedAlbum(fake, 1);
    for (const [i, userId] of [VIEWER, FRIEND, STRANGER].entries()) {
      fake.ratings.push({ userId, albumId: albumId(1), score: 7 + i });
    }
    fake.reviews.push(
      {
        id: albumId(91),
        userId: STRANGER,
        albumId: albumId(1),
        body: "liked",
        isSpoiler: false,
        createdAt: new Date(1),
        likes: 5,
      },
      {
        id: albumId(92),
        userId: FRIEND,
        albumId: albumId(1),
        body: "spoiler",
        isSpoiler: true,
        createdAt: new Date(2),
        likes: 9,
      },
      {
        id: albumId(93),
        userId: VIEWER,
        albumId: albumId(1),
        body: "mine",
        isSpoiler: false,
        createdAt: new Date(3),
        likes: 1,
      },
    );
    const anon = await service.getArtist(undefined, ARTIST_ID);
    const signedIn = await service.getArtist(VIEWER_CLERK, ARTIST_ID);
    expect(anon.featuredReviews.map((r) => r.body)).toEqual(["liked", "mine"]);
    expect(anon.featuredReviews[0]).toMatchObject({
      score: 9,
      likeCount: 5,
      author: { username: "u3" },
    });
    expect(signedIn.featuredReviews).toEqual(anon.featuredReviews);
  });

  it("anonymous callers get viewer null and no per-user query", async () => {
    seedAlbum(fake, 1);
    const detail = await service.getArtist(undefined, ARTIST_ID);
    expect(detail.viewer).toBeNull();
    expect(fake.calls["user.findUnique"]).toBeUndefined();
  });

  it("a signed-in caller without a local user gets viewer null", async () => {
    seedAlbum(fake, 1);
    const detail = await service.getArtist("clerk_unsynced", ARTIST_ID);
    expect(detail.viewer).toBeNull();
  });

  it("computes the viewer's relationship with the artist", async () => {
    for (let n = 1; n <= 5; n++) seedAlbum(fake, n);
    fake.listens.push(
      { userId: VIEWER, albumId: albumId(1) },
      { userId: VIEWER, albumId: albumId(1) },
    );
    fake.ratings.push(
      { userId: VIEWER, albumId: albumId(1), score: 8 },
      { userId: VIEWER, albumId: albumId(2), score: 9 }, // rated without a listen: still listened
      { userId: STRANGER, albumId: albumId(3), score: 10 },
    );
    fake.wants.push(
      { userId: VIEWER, albumId: albumId(4) },
      { userId: VIEWER, albumId: albumId(2) }, // saved but resolved: not pending
      { userId: STRANGER, albumId: albumId(5) },
    );
    fake.reviews.push(
      {
        id: albumId(81),
        userId: FRIEND,
        albumId: albumId(3),
        body: "friend",
        isSpoiler: false,
        createdAt: new Date(5),
        likes: 0,
      },
      {
        id: albumId(82),
        userId: STRANGER,
        albumId: albumId(3),
        body: "stranger",
        isSpoiler: false,
        createdAt: new Date(6),
        likes: 0,
      },
    );
    fake.ratings.push({ userId: FRIEND, albumId: albumId(3), score: 6 });

    const detail = artistDetailSchema.parse(
      await service.getArtist(VIEWER_CLERK, ARTIST_ID),
    );
    expect(detail.viewer).toMatchObject({
      listenedCount: 2,
      ratedCount: 2,
      averageScore: 8.5,
      savedCount: 1,
      favoriteAlbum: { id: albumId(2), title: "Album 2", score: 9 },
    });
    expect(detail.viewer?.followingReviews.map((r) => r.body)).toEqual([
      "friend",
    ]);
  });

  it("viewer with no activity gets zeroed stats and no favorite", async () => {
    seedAlbum(fake, 1);
    const detail = await service.getArtist(VIEWER_CLERK, ARTIST_ID);
    expect(detail.viewer).toEqual({
      listenedCount: 0,
      ratedCount: 0,
      averageScore: null,
      savedCount: 0,
      favoriteAlbum: null,
      followingReviews: [],
    });
  });

  it("issues a constant number of queries for a large discography", async () => {
    for (let n = 1; n <= 200; n++) seedAlbum(fake, n);
    await service.getArtist(VIEWER_CLERK, ARTIST_ID);
    const total = Object.values(fake.calls).reduce((s, x) => s + x, 0);
    expect(fake.calls["album.findMany"]).toBe(1);
    expect(fake.calls["rating.groupBy"]).toBe(1);
    expect(total).toBeLessThanOrEqual(9);
  });
});

describe("ArtistsService.listAlbums", () => {
  let fake: ReturnType<typeof createFakePrisma>;
  let service: ArtistsService;
  const ids = (page: { items: { id: string }[] }) =>
    page.items.map((a) => Number(a.id.slice(-2)));

  beforeEach(() => {
    fake = createFakePrisma();
    service = new ArtistsService(fake.prisma);
    fake.artists.set(ARTIST_ID, {
      id: ARTIST_ID,
      name: "Travis Scott",
      imageUrl: null,
      spotifyId: "sp1",
    });
    fake.users.set(VIEWER_CLERK, VIEWER);
    // 1: 2001 pop 99, 2: 2002 pop 98, 3: no date pop 97, 4: 2004 pop 96
    for (const n of [1, 2, 3, 4]) {
      seedAlbum(fake, n, n === 3 ? { releaseDate: null } : {});
    }
  });

  it("returns 404 for an unknown artist", async () => {
    await expect(
      service.listAlbums(undefined, UNKNOWN_ID, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("rejects an invalid sort with 400", async () => {
    await expect(
      service.listAlbums(undefined, ARTIST_ID, { sort: "loudest" }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("sorts newest and oldest with undated albums last", async () => {
    const newest = await service.listAlbums(undefined, ARTIST_ID, {});
    expect(ids(newest)).toEqual([4, 2, 1, 3]);
    const oldest = await service.listAlbums(undefined, ARTIST_ID, {
      sort: "oldest",
    });
    expect(ids(oldest)).toEqual([1, 2, 4, 3]);
    expect(artistAlbumsPageSchema.parse(newest).items[0]).toEqual({
      id: albumId(4),
      title: "Album 4",
      coverUrl: "https://img/4.jpg",
      releaseYear: 2004,
      average: null,
      ratingCount: 0,
      viewer: null,
    });
  });

  it("sorts top rated with unrated albums last", async () => {
    fake.ratings.push(
      { userId: STRANGER, albumId: albumId(2), score: 6 },
      { userId: FRIEND, albumId: albumId(4), score: 9 },
      { userId: STRANGER, albumId: albumId(4), score: 9 },
    );
    const page = await service.listAlbums(undefined, ARTIST_ID, {
      sort: "top_rated",
    });
    expect(ids(page)).toEqual([4, 2, 1, 3]);
    expect(page.items[0]).toMatchObject({ average: 9, ratingCount: 2 });
  });

  it("reports whether popularity data exists", async () => {
    const withData = await service.listAlbums(undefined, ARTIST_ID, {
      sort: "popularity",
    });
    expect(withData.popularityAvailable).toBe(true);
    expect(ids(withData)).toEqual([1, 2, 3, 4]);
    for (const a of fake.albums) a.popularityScore = 0;
    const without = await service.listAlbums(undefined, ARTIST_ID, {});
    expect(without.popularityAvailable).toBe(false);
  });

  it("paginates with an opaque cursor", async () => {
    const first = await service.listAlbums(undefined, ARTIST_ID, {
      limit: "3",
    });
    expect(ids(first)).toEqual([4, 2, 1]);
    expect(first).toMatchObject({ total: 4, nextCursor: "3" });
    const second = await service.listAlbums(undefined, ARTIST_ID, {
      limit: "3",
      cursor: first.nextCursor!,
    });
    expect(ids(second)).toEqual([3]);
    expect(second.nextCursor).toBeNull();
  });

  it("requires a session for personal filters", async () => {
    await expect(
      service.listAlbums(undefined, ARTIST_ID, { filter: "unheard" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("filters by the viewer's listened, unheard and saved albums", async () => {
    fake.listens.push({ userId: VIEWER, albumId: albumId(1) });
    fake.ratings.push(
      { userId: VIEWER, albumId: albumId(2), score: 8 },
      { userId: STRANGER, albumId: albumId(4), score: 3 },
    );
    fake.wants.push(
      { userId: VIEWER, albumId: albumId(4) },
      { userId: VIEWER, albumId: albumId(1) }, // saved but listened: not "saved"
      { userId: STRANGER, albumId: albumId(3) },
    );
    const run = (filter: string) =>
      service.listAlbums(VIEWER_CLERK, ARTIST_ID, { filter });
    expect(ids(await run("listened"))).toEqual([2, 1]);
    expect(ids(await run("unheard"))).toEqual([4, 3]);
    const saved = await run("saved");
    expect(ids(saved)).toEqual([4]);
    expect(saved.total).toBe(1);
    expect(saved.items[0]!.viewer).toEqual({
      resolved: false,
      score: null,
      wantToListenId: `55555555-5555-4555-8555-${albumId(4).slice(-12)}`,
    });
    const all = await run("all");
    expect(all.items.find((a) => a.id === albumId(2))!.viewer).toEqual({
      resolved: true,
      score: 8,
      wantToListenId: null,
    });
  });

  it("issues a constant number of queries for a large discography", async () => {
    for (let n = 5; n <= 300; n++) seedAlbum(fake, n);
    const before = { ...fake.calls };
    const page = await service.listAlbums(VIEWER_CLERK, ARTIST_ID, {
      filter: "unheard",
    });
    expect(page.total).toBe(300);
    const delta = Object.entries(fake.calls).reduce(
      (s, [k, v]) => s + v - (before[k] ?? 0),
      0,
    );
    expect(delta).toBeLessThanOrEqual(7);
  });
});
