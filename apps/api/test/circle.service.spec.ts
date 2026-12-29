import { describe, expect, it, vi } from "vitest";
import { CircleService } from "../src/recommendations/circle.service.js";
import type { PrismaService } from "../src/prisma/prisma.service.js";

/**
 * Mapping and empty paths. The query itself (circle membership, exclusions,
 * ranking) is proven against real Postgres in `circle.postgres.spec.ts`.
 */
function setup(options: { userId?: string; grouped?: unknown[] } = {}) {
  const groupBy = vi.fn().mockResolvedValue(options.grouped ?? []);
  const findMany = vi
    .fn()
    .mockResolvedValue([
      albumRow("album-1", "Blue Train", null),
      albumRow("album-2", "OK Computer", new Date("1997-06-16T00:00:00.000Z")),
    ]);
  const prisma = {
    client: {
      user: {
        findUnique: async () =>
          options.userId ? { id: options.userId } : null,
      },
      rating: { groupBy },
      album: { findMany },
    },
  } as unknown as PrismaService;
  return { service: new CircleService(prisma), groupBy, findMany };
}

function albumRow(id: string, title: string, releaseDate: Date | null) {
  return {
    id,
    title,
    coverUrl: null,
    releaseDate,
    primaryArtist: { id: `artist-of-${id}`, name: "Artist" },
    ratings: [
      {
        score: 9,
        user: {
          profile: { username: "ana", displayName: "Ana", avatarUrl: null },
        },
      },
    ],
  };
}

describe("CircleService", () => {
  it("returns nothing for a caller who is not synced yet", async () => {
    const { service, groupBy } = setup();

    expect(await service.getCircle("clerk_1")).toEqual({ items: [] });
    expect(groupBy).not.toHaveBeenCalled();
  });

  it("does not load albums when the circle recommends nothing", async () => {
    const { service, findMany } = setup({ userId: "user-1" });

    expect(await service.getCircle("clerk_1")).toEqual({ items: [] });
    expect(findMany).not.toHaveBeenCalled();
  });

  it("keeps the ranking order when attaching the albums", async () => {
    const { service } = setup({
      userId: "user-1",
      grouped: [
        { albumId: "album-2", _count: { albumId: 3 } },
        { albumId: "album-1", _count: { albumId: 1 } },
      ],
    });

    const { items } = await service.getCircle("clerk_1");

    expect(items.map((item) => item.album.id)).toEqual(["album-2", "album-1"]);
    expect(items[0]).toEqual({
      album: {
        id: "album-2",
        title: "OK Computer",
        coverUrl: null,
        releaseYear: 1997,
        primaryArtistId: "artist-of-album-2",
        primaryArtistName: "Artist",
      },
      recommenderCount: 3,
      recommender: { username: "ana", displayName: "Ana", score: 9 },
    });
  });
});
