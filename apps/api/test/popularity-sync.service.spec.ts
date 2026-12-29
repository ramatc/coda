import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../src/prisma/prisma.service.js";
import type { SearchQueue } from "../src/search/search-queue.js";
import type { ListenBrainzClient } from "../src/catalog-import/listenbrainz.client.js";
import { PopularitySyncService } from "../src/catalog-import/popularity-sync.service.js";
import { POPULARITY_BATCH_SIZE } from "../src/catalog-import/catalog-import.constants.js";

interface AlbumRow {
  id: string;
  mbid: string | null;
  spotifyId: string | null;
  popularityScore: number;
}

function album(n: number, overrides: Partial<AlbumRow> = {}): AlbumRow {
  const key = String(n).padStart(4, "0");
  return {
    id: `id-${key}`,
    mbid: `rg-${key}`,
    spotifyId: `sp-${key}`,
    popularityScore: 0,
    ...overrides,
  };
}

function setup(rows: AlbumRow[], counts: Record<string, number>) {
  const prisma = {
    client: {
      album: {
        findMany: async (args: {
          take: number;
          cursor?: { id: string };
          where: { mbid: { not: null } };
        }) => {
          expect(args.where).toEqual({ mbid: { not: null } });
          const all = rows
            .filter((r) => r.mbid !== null)
            .sort((a, b) => a.id.localeCompare(b.id));
          const start = args.cursor
            ? all.findIndex((r) => r.id === args.cursor!.id) + 1
            : 0;
          return all.slice(start, start + args.take).map((r) => ({ ...r }));
        },
        updateMany: async (args: {
          where: { id: string };
          data: { popularityScore: number };
        }) => {
          const row = rows.find((r) => r.id === args.where.id);
          if (row) Object.assign(row, args.data);
          return { count: row ? 1 : 0 };
        },
      },
    },
  } as unknown as PrismaService;
  const getListenerCounts = vi.fn(
    async (mbids: string[]) =>
      new Map(mbids.filter((m) => m in counts).map((m) => [m, counts[m]!])),
  );
  const enqueueAlbumSync = vi.fn(async (_spotifyId: string) => undefined);
  const service = new PopularitySyncService(
    prisma,
    { getListenerCounts } as unknown as ListenBrainzClient,
    { enqueueAlbumSync } as unknown as SearchQueue,
  );
  return { service, getListenerCounts, enqueueAlbumSync };
}

describe("PopularitySyncService", () => {
  it("stores listener counts and refreshes the search index", async () => {
    const rows = [album(1), album(2)];
    const { service, enqueueAlbumSync } = setup(rows, {
      "rg-0001": 42,
      "rg-0002": 7,
    });

    expect(await service.syncAll()).toEqual({ checked: 2, updated: 2 });

    expect(rows.map((r) => r.popularityScore)).toEqual([42, 7]);
    expect(enqueueAlbumSync.mock.calls.flat()).toEqual(["sp-0001", "sp-0002"]);
  });

  it("skips albums without an mbid and keeps scores ListenBrainz has no data for", async () => {
    const rows = [
      album(1, { mbid: null }),
      album(2, { popularityScore: 30 }),
      album(3, { popularityScore: 5 }),
    ];
    const { service, getListenerCounts, enqueueAlbumSync } = setup(rows, {
      "rg-0003": 5,
    });

    expect(await service.syncAll()).toEqual({ checked: 2, updated: 0 });

    expect(getListenerCounts).toHaveBeenCalledWith(["rg-0002", "rg-0003"]);
    expect(rows.map((r) => r.popularityScore)).toEqual([0, 30, 5]);
    // Unchanged albums are not re-indexed.
    expect(enqueueAlbumSync).not.toHaveBeenCalled();
  });

  it("walks the whole catalog in batches", async () => {
    const rows = Array.from({ length: POPULARITY_BATCH_SIZE + 1 }, (_, i) =>
      album(i),
    );
    const counts = Object.fromEntries(rows.map((r) => [r.mbid!, 9]));
    const { service, getListenerCounts } = setup(rows, counts);

    expect(await service.syncAll()).toEqual({
      checked: POPULARITY_BATCH_SIZE + 1,
      updated: POPULARITY_BATCH_SIZE + 1,
    });

    expect(getListenerCounts.mock.calls.map(([m]) => m.length)).toEqual([
      POPULARITY_BATCH_SIZE,
      1,
    ]);
    expect(rows.every((r) => r.popularityScore === 9)).toBe(true);
  });

  it("still stores every score when the search queue is down, trying it once", async () => {
    const rows = [album(1), album(2)];
    const { service, enqueueAlbumSync } = setup(rows, {
      "rg-0001": 42,
      "rg-0002": 7,
    });
    enqueueAlbumSync.mockRejectedValue(new Error("redis down"));

    expect(await service.syncAll()).toEqual({ checked: 2, updated: 2 });

    expect(rows.map((r) => r.popularityScore)).toEqual([42, 7]);
    expect(enqueueAlbumSync).toHaveBeenCalledTimes(1);
  });
});
