import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RecommendationStatus } from "@coda/db";
import { CircleService } from "../src/recommendations/circle.service.js";
import { CIRCLE_LIMIT } from "../src/recommendations/recommendations.constants.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { INTEGRATION_ENABLED, isThrowawayDatabase } from "./integration.js";

/**
 * Real-Postgres proof of the From Your Circle query: who counts as the circle,
 * which albums are excluded, and the ranking. Runs only against a THROWAWAY
 * database: it creates and deletes its own rows.
 */
const RUNNABLE =
  INTEGRATION_ENABLED && isThrowawayDatabase(process.env.DATABASE_URL);

describe.skipIf(!RUNNABLE)("From Your Circle (postgres)", () => {
  const prismaService = new PrismaService();
  const prisma = prismaService.client;
  const service = new CircleService(prismaService);
  const runTag = randomUUID();
  const userIds: string[] = [];
  const albumIds: string[] = [];
  let artistId = "";

  async function createUser(label: string, withProfile = true) {
    const user = await prisma.user.create({
      data: {
        clerkUserId: `integration-${runTag}-${label}`,
        email: `integration-${runTag}-${label}@example.test`,
        ...(withProfile
          ? {
              profile: {
                create: { username: `${label}-${runTag}`, displayName: label },
              },
            }
          : {}),
      },
    });
    userIds.push(user.id);
    return user;
  }

  async function createAlbum(label: string): Promise<string> {
    const album = await prisma.album.create({
      data: { title: label, primaryArtistId: artistId },
    });
    albumIds.push(album.id);
    return album.id;
  }

  async function follow(followerId: string, followingId: string) {
    await prisma.follow.create({ data: { followerId, followingId } });
  }

  async function rate(userId: string, albumId: string, score: number) {
    await prisma.rating.create({ data: { userId, albumId, score } });
  }

  async function titles(clerkUserId: string): Promise<string[]> {
    const { items } = await service.getCircle(clerkUserId);
    return items.map((item) => item.album.title);
  }

  beforeAll(async () => {
    const artist = await prisma.artist.create({
      data: { name: `integration-${runTag}` },
    });
    artistId = artist.id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.album.deleteMany({ where: { id: { in: albumIds } } });
    await prisma.artist.deleteMany({ where: { id: artistId } });
    await prismaService.onModuleDestroy();
  });

  it("ranks by how many followed users agree, then by their average", async () => {
    const caller = await createUser("rank-caller");
    const ana = await createUser("rank-ana");
    const ben = await createUser("rank-ben");
    await follow(caller.id, ana.id);
    await follow(caller.id, ben.id);
    const solo8 = await createAlbum("solo 8");
    const solo10 = await createAlbum("solo 10");
    const both = await createAlbum("both");
    await rate(ana.id, solo8, 8);
    await rate(ben.id, solo10, 10);
    await rate(ana.id, both, 8);
    await rate(ben.id, both, 9);

    const { items } = await service.getCircle(caller.clerkUserId);

    expect(items.map((item) => item.album.title)).toEqual([
      "both",
      "solo 10",
      "solo 8",
    ]);
    // The highest score is the one named on the card.
    expect(items[0]).toMatchObject({
      recommenderCount: 2,
      recommender: {
        username: `rank-ben-${runTag}`,
        displayName: "rank-ben",
        score: 9,
      },
    });
  });

  it("ignores scores below 8 and people the caller does not follow", async () => {
    const caller = await createUser("who-caller");
    const followed = await createUser("who-followed");
    const follower = await createUser("who-follower");
    await follow(caller.id, followed.id);
    // Following is one-way: someone who follows the caller is not the circle.
    await follow(follower.id, caller.id);
    await rate(followed.id, await createAlbum("a 7"), 7);
    await rate(follower.id, await createAlbum("by a follower"), 10);
    await rate(followed.id, await createAlbum("an 8"), 8);

    expect(await titles(caller.clerkUserId)).toEqual(["an 8"]);

    await prisma.follow.deleteMany({ where: { followerId: caller.id } });
    expect(await titles(caller.clerkUserId)).toEqual([]);
  });

  it("excludes what the caller listened to, rated, saved, favorited or dismissed", async () => {
    const caller = await createUser("ex-caller");
    const friend = await createUser("ex-friend");
    await follow(caller.id, friend.id);
    const ids: Record<string, string> = {};
    for (const label of [
      "listened",
      "rated",
      "saved",
      "favorited",
      "dismissed",
      "only recommended",
    ]) {
      ids[label] = await createAlbum(label);
      await rate(friend.id, ids[label], 9);
    }
    const own = (label: string) => ({
      userId: caller.id,
      albumId: ids[label]!,
    });
    await prisma.listen.create({ data: own("listened") });
    await rate(caller.id, ids.rated!, 3);
    await prisma.wantToListen.create({ data: own("saved") });
    await prisma.userAlbumFavorite.create({ data: own("favorited") });
    await prisma.recommendation.create({
      data: {
        ...own("dismissed"),
        score: 0.5,
        status: RecommendationStatus.DISMISSED,
      },
    });
    await prisma.recommendation.create({
      data: { ...own("only recommended"), score: 0.5 },
    });

    expect(await titles(caller.clerkUserId)).toEqual(["only recommended"]);
  });

  it("caps the list and skips users without a profile", async () => {
    const caller = await createUser("cap-caller");
    const friend = await createUser("cap-friend");
    const nameless = await createUser("cap-nameless", false);
    await follow(caller.id, friend.id);
    await follow(caller.id, nameless.id);
    await rate(nameless.id, await createAlbum("nameless pick"), 10);
    for (let n = 0; n <= CIRCLE_LIMIT; n += 1) {
      await rate(friend.id, await createAlbum(`cap ${n}`), 8);
    }

    const result = await titles(caller.clerkUserId);

    expect(result).toHaveLength(CIRCLE_LIMIT);
    expect(result).not.toContain("nameless pick");
  });
});
