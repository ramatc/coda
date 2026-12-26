import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProductEventType } from "@coda/db";
import { ProductEventsService } from "../src/product-events/product-events.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { INTEGRATION_ENABLED, isThrowawayDatabase } from "./integration.js";

/**
 * Real-Postgres proof of the 14-day listen-conversion metric (raw SQL, which
 * the in-memory fakes cannot exercise) and of the (user, type, album, day)
 * dedup index. Runs only against a THROWAWAY database (`coda_test`,
 * `coda_scratch`): it creates and deletes its own users, artist and albums.
 *
 * Isolation from other rows in the same database: every impression here is
 * dated in 2001, and the metric is queried for 2001 only.
 */
const RUNNABLE =
  INTEGRATION_ENABLED && isThrowawayDatabase(process.env.DATABASE_URL);

const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date("2001-03-01T12:00:00.000Z");
const at = (days: number) => new Date(T0.getTime() + days * DAY_MS);

describe.skipIf(!RUNNABLE)("ProductEventsService (postgres)", () => {
  const prismaService = new PrismaService();
  const prisma = prismaService.client;
  const service = new ProductEventsService(prismaService);
  const runTag = randomUUID();
  const userIds: string[] = [];
  const albumIds: string[] = [];
  let artistId = "";

  async function createUser(label: string): Promise<string> {
    const user = await prisma.user.create({
      data: {
        clerkUserId: `integration-${runTag}-${label}`,
        email: `integration-${runTag}-${label}@example.test`,
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  async function createAlbum(label: string): Promise<string> {
    const album = await prisma.album.create({
      data: { title: `${runTag}-${label}`, primaryArtistId: artistId },
    });
    albumIds.push(album.id);
    return album.id;
  }

  async function impression(userId: string, albumId: string, when: Date) {
    await prisma.productEvent.create({
      data: {
        userId,
        albumId,
        type: ProductEventType.RECOMMENDATION_IMPRESSION,
        occurredAt: when,
        day: new Date(
          Date.UTC(
            when.getUTCFullYear(),
            when.getUTCMonth(),
            when.getUTCDate(),
          ),
        ),
      },
    });
  }

  async function listen(userId: string, albumId: string, when: Date) {
    await prisma.listen.create({
      data: { userId, albumId, listenedAt: when },
    });
  }

  beforeAll(async () => {
    const artist = await prisma.artist.create({
      data: { name: `integration-${runTag}` },
    });
    artistId = artist.id;
  });

  afterAll(async () => {
    // Users cascade to their listens and product events; albums and the
    // artist are then free to delete.
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.album.deleteMany({ where: { id: { in: albumIds } } });
    await prisma.artist.deleteMany({ where: { id: artistId } });
    await prismaService.onModuleDestroy();
  });

  it("credits only listens on or after the first impression and within 14 days", async () => {
    const user = await createUser("metric");
    const other = await createUser("metric-other");
    const inWindow = await createAlbum("in-window");
    const tooLate = await createAlbum("too-late");
    const before = await createAlbum("listened-before");
    const reShown = await createAlbum("re-shown");
    const otherUsers = await createAlbum("other-user");

    await impression(user, inWindow, at(0));
    await listen(user, inWindow, at(13));

    await impression(user, tooLate, at(0));
    await listen(user, tooLate, at(15));

    await impression(user, before, at(0));
    await listen(user, before, at(-1));

    // Shown on day 0 and again on day 20: counted once, from day 0, so a
    // listen on day 25 is outside the window of the FIRST impression.
    await impression(user, reShown, at(0));
    await impression(user, reShown, at(20));
    await listen(user, reShown, at(25));

    // Another user's listen never converts this user's recommendation.
    await impression(user, otherUsers, at(0));
    await listen(other, otherUsers, at(1));

    const result = await service.recommendationListenConversion(
      new Date("2001-02-01T00:00:00.000Z"),
      new Date("2001-04-01T00:00:00.000Z"),
    );

    expect(result).toEqual({ recommended: 5, listened: 1, rate: 0.2 });
  });

  it("treats the window as [first impression, +14 days) to the millisecond", async () => {
    const user = await createUser("bounds");
    const atShown = await createAlbum("at-shown");
    const lastMs = await createAlbum("last-ms");
    const exactly14 = await createAlbum("exactly-14");
    const msBefore = await createAlbum("ms-before");
    const base = new Date("2001-06-01T12:00:00.000Z");
    const plus = (ms: number) => new Date(base.getTime() + ms);

    for (const album of [atShown, lastMs, exactly14, msBefore]) {
      await impression(user, album, base);
    }
    await listen(user, atShown, base);
    await listen(user, lastMs, plus(14 * DAY_MS - 1));
    await listen(user, exactly14, plus(14 * DAY_MS));
    await listen(user, msBefore, plus(-1));

    const result = await service.recommendationListenConversion(
      new Date("2001-06-01T00:00:00.000Z"),
      new Date("2001-06-02T00:00:00.000Z"),
    );

    expect(result).toEqual({ recommended: 4, listened: 2, rate: 0.5 });
  });

  it("does not count a pair whose first impression is before the range", async () => {
    const user = await createUser("pre-range");
    const album = await createAlbum("pre-range");
    await impression(user, album, new Date("2001-09-01T12:00:00.000Z"));
    await impression(user, album, new Date("2001-10-01T12:00:00.000Z"));
    await listen(user, album, new Date("2001-10-02T12:00:00.000Z"));

    const result = await service.recommendationListenConversion(
      new Date("2001-10-01T00:00:00.000Z"),
      new Date("2001-11-01T00:00:00.000Z"),
    );

    expect(result).toEqual({ recommended: 0, listened: 0, rate: null });
  });

  it("returns a null rate when nothing was recommended in range", async () => {
    const result = await service.recommendationListenConversion(
      new Date("1990-01-01T00:00:00.000Z"),
      new Date("1990-02-01T00:00:00.000Z"),
    );

    expect(result).toEqual({ recommended: 0, listened: 0, rate: null });
  });

  it("keeps one impression per user, album and day under concurrent records", async () => {
    const user = await createUser("dedup");
    const album = await createAlbum("dedup");
    const clerkUserId = `integration-${runTag}-dedup`;
    const pinned = new ProductEventsService(prismaService, () => at(100));
    const body = {
      events: [{ type: "recommendation_impression" as const, albumId: album }],
    };

    const results = await Promise.all(
      Array.from({ length: 5 }, () => pinned.record(clerkUserId, body)),
    );

    expect(results.reduce((sum, r) => sum + r.recorded, 0)).toBe(1);
    expect(
      await prisma.productEvent.count({
        where: { userId: user, albumId: album },
      }),
    ).toBe(1);
  });
});
