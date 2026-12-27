import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RecommendationStatus } from "@coda/db";
import { RecoGenerationService } from "../src/recommendations/reco-generation.service.js";
import { RecommendationsService } from "../src/recommendations/recommendations.service.js";
import type { RecoQueue } from "../src/recommendations/reco.queue.js";
import {
  CANDIDATE_LIMIT,
  MAX_ACTIVE_RECOMMENDATIONS,
} from "../src/recommendations/recommendations.constants.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { INTEGRATION_ENABLED, isThrowawayDatabase } from "./integration.js";

/**
 * Real-Postgres proof of what the in-memory fakes cannot show: the read-time
 * exclusion's Prisma relation filters (`album.listens.none` & co.) and the
 * upsert guard that keeps a concurrent dismissal dismissed. Runs only against
 * a THROWAWAY database: it creates and deletes its own rows.
 */
const RUNNABLE =
  INTEGRATION_ENABLED && isThrowawayDatabase(process.env.DATABASE_URL);

describe.skipIf(!RUNNABLE)("Recommendations (postgres)", () => {
  const prismaService = new PrismaService();
  const prisma = prismaService.client;
  const generation = new RecoGenerationService(prismaService);
  const runTag = randomUUID();
  const userIds: string[] = [];
  const albumIds: string[] = [];
  const genreIds: string[] = [];
  let artistId = "";

  async function createUser(label: string) {
    const user = await prisma.user.create({
      data: {
        clerkUserId: `integration-${runTag}-${label}`,
        email: `integration-${runTag}-${label}@example.test`,
      },
    });
    userIds.push(user.id);
    return user;
  }

  async function createAlbum(label: string): Promise<string> {
    const album = await prisma.album.create({
      data: { title: `${runTag}-${label}`, primaryArtistId: artistId },
    });
    albumIds.push(album.id);
    return album.id;
  }

  async function recommend(
    userId: string,
    albumId: string,
    status: RecommendationStatus = RecommendationStatus.ACTIVE,
  ): Promise<string> {
    const row = await prisma.recommendation.create({
      data: { userId, albumId, score: 0.5, reason: {}, status },
    });
    return row.id;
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
    await prisma.genre.deleteMany({ where: { id: { in: genreIds } } });
    await prisma.artist.deleteMany({ where: { id: artistId } });
    await prismaService.onModuleDestroy();
  });

  it("hides albums the caller listened to, rated or saved, but not another user's", async () => {
    const caller = await createUser("caller");
    const other = await createUser("other");
    const listened = await createAlbum("listened");
    const rated = await createAlbum("rated");
    const saved = await createAlbum("saved");
    const othersListen = await createAlbum("others-listen");
    for (const album of [listened, rated, saved, othersListen]) {
      await recommend(caller.id, album);
    }
    await prisma.listen.create({
      data: { userId: caller.id, albumId: listened },
    });
    await prisma.rating.create({
      data: { userId: caller.id, albumId: rated, score: 3 },
    });
    await prisma.wantToListen.create({
      data: { userId: caller.id, albumId: saved },
    });
    await prisma.listen.create({
      data: { userId: other.id, albumId: othersListen },
    });
    const service = new RecommendationsService(
      prismaService,
      { generateForUser: vi.fn() } as unknown as RecoGenerationService,
      { enqueueDebouncedGeneration: vi.fn() } as unknown as RecoQueue,
    );

    const { status, items } = await service.getRecommendations(
      caller.clerkUserId,
    );

    expect(status).toBe("ok");
    expect(items.map((item) => item.album.id)).toEqual([othersListen]);
  });

  it("explores albums beyond a full popular pool", async () => {
    const user = await createUser("explore");
    const genre = await prisma.genre.create({
      data: { slug: `integration-${runTag}`, name: `integration-${runTag}` },
    });
    genreIds.push(genre.id);
    await prisma.userGenrePreference.create({
      data: { userId: user.id, genreId: genre.id },
    });
    const albums = Array.from({ length: CANDIDATE_LIMIT + 30 }, (_, n) => ({
      id: randomUUID(),
      title: `${runTag}-explore-${n}`,
      primaryArtistId: artistId,
      popularityScore: n < CANDIDATE_LIMIT ? 100 : 0,
    }));
    albumIds.push(...albums.map((album) => album.id));
    await prisma.album.createMany({ data: albums });
    await prisma.albumGenre.createMany({
      data: albums.map((album) => ({ albumId: album.id, genreId: genre.id })),
    });

    const result = await generation.generateForUser(user.id);

    expect(result.generated).toBe(MAX_ACTIVE_RECOMMENDATIONS);
    const obscure = await prisma.recommendation.count({
      where: { userId: user.id, album: { popularityScore: 0 } },
    });
    expect(obscure).toBeGreaterThan(0);
  });

  it("never resurrects a dismissal that lands between exclusion and upsert", async () => {
    const user = await createUser("race");
    const album = await createAlbum("race");
    // The run already computed its top set (with `album` in it) when the
    // user dismissed; now it persists.
    await recommend(user.id, album, RecommendationStatus.DISMISSED);
    const persist = (
      generation as unknown as {
        persist: (
          userId: string,
          top: { albumId: string; score: number; reason: object }[],
        ) => Promise<number>;
      }
    ).persist.bind(generation);

    await persist(user.id, [
      {
        albumId: album,
        score: 0.9,
        reason: { topGenre: null, matchedArtist: false },
      },
    ]);

    const row = await prisma.recommendation.findUniqueOrThrow({
      where: { userId_albumId: { userId: user.id, albumId: album } },
    });
    expect(row.status).toBe(RecommendationStatus.DISMISSED);
  });
});
