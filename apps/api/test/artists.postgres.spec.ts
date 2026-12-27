import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ArtistsService } from "../src/artists/artists.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { INTEGRATION_ENABLED, isThrowawayDatabase } from "./integration.js";

/**
 * Real-Postgres proof of the artist page queries the in-memory fakes cannot
 * exercise: `rating.groupBy` over the discography, `listen.findMany` with
 * `distinct`, the like-count ordering, and the `user.followers.some` relation
 * filter for followed users' reviews. Runs only against a THROWAWAY database
 * and deletes only the rows it created.
 */
const RUNNABLE =
  INTEGRATION_ENABLED && isThrowawayDatabase(process.env.DATABASE_URL);

describe.skipIf(!RUNNABLE)("ArtistsService (postgres)", () => {
  const prismaService = new PrismaService();
  const prisma = prismaService.client;
  const service = new ArtistsService(prismaService);
  const tag = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const albumIds: string[] = [];
  let artistId = "";

  async function createUser(label: string): Promise<string> {
    const user = await prisma.user.create({
      data: {
        clerkUserId: `integration-${tag}-${label}`,
        email: `integration-${tag}-${label}@example.test`,
        profile: {
          create: { username: `it${tag}${label}`, displayName: label },
        },
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  async function createAlbum(label: string, year: number): Promise<string> {
    const album = await prisma.album.create({
      data: {
        title: `${tag}-${label}`,
        primaryArtistId: artistId,
        releaseDate: new Date(Date.UTC(year, 0, 1)),
      },
    });
    albumIds.push(album.id);
    return album.id;
  }

  async function rate(userId: string, albumId: string, score: number) {
    await prisma.rating.create({ data: { userId, albumId, score } });
  }

  beforeAll(async () => {
    artistId = (
      await prisma.artist.create({ data: { name: `integration-${tag}` } })
    ).id;
  });

  afterAll(async () => {
    // Users cascade to listens, ratings, reviews, likes, follows and saves.
    await prisma.review.deleteMany({ where: { albumId: { in: albumIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.album.deleteMany({ where: { id: { in: albumIds } } });
    await prisma.artist.deleteMany({ where: { id: artistId } });
    await prismaService.onModuleDestroy();
  });

  it("aggregates the discography and resolves the viewer in real SQL", async () => {
    const viewer = await createUser("viewer");
    const friend = await createUser("friend");
    const s1 = await createUser("s1");
    const s2 = await createUser("s2");
    const a = await createAlbum("a", 2015);
    const b = await createAlbum("b", 2018);

    for (const [user, score] of [
      [friend, 9],
      [s1, 10],
      [s2, 8],
    ] as const) {
      await rate(user, a, score);
    }
    await rate(viewer, b, 7);
    await prisma.listen.createMany({
      data: [
        { userId: viewer, albumId: a },
        { userId: viewer, albumId: a },
      ],
    });
    await prisma.wantToListen.create({ data: { userId: viewer, albumId: b } });
    await prisma.follow.create({
      data: { followerId: viewer, followingId: friend },
    });

    const friendReview = await prisma.review.create({
      data: { userId: friend, albumId: a, body: "friend" },
    });
    const strangerReview = await prisma.review.create({
      data: { userId: s1, albumId: a, body: "liked" },
    });
    await prisma.reviewLike.createMany({
      data: [
        { userId: viewer, reviewId: strangerReview.id },
        { userId: s2, reviewId: strangerReview.id },
      ],
    });

    const clerk = `integration-${tag}-viewer`;
    const detail = await service.getArtist(clerk, artistId);

    expect(detail.albumCount).toBe(2);
    expect(detail.topRated).toEqual([
      expect.objectContaining({ id: a, average: 9, ratingCount: 3 }),
    ]);
    expect(detail.featuredReviews.map((r) => [r.id, r.likeCount])).toEqual([
      [strangerReview.id, 2],
      [friendReview.id, 0],
    ]);
    expect(detail.viewer).toMatchObject({
      listenedCount: 2,
      ratedCount: 1,
      averageScore: 7,
      savedCount: 0,
      favoriteAlbum: { id: b, score: 7 },
    });
    expect(detail.viewer?.followingReviews.map((r) => r.id)).toEqual([
      friendReview.id,
    ]);

    const page = await service.listAlbums(clerk, artistId, {
      sort: "top_rated",
    });
    expect(page.items.map((x) => [x.id, x.viewer?.resolved])).toEqual([
      [a, true],
      [b, true],
    ]);
    expect(page.popularityAvailable).toBe(false);
  });
});
