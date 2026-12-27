import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@coda/db";
import { OnboardingService } from "../src/onboarding/onboarding.service.js";
import type { PrismaService } from "../src/prisma/prisma.service.js";
import type { RecoQueue } from "../src/recommendations/reco.queue.js";

/** Records the recommendation-generation trigger fired on onboarding completion. */
function createRecoQueueStub() {
  const enqueueGeneration = vi.fn().mockResolvedValue(undefined);
  const enqueueDebouncedGeneration = vi.fn().mockResolvedValue(undefined);
  return {
    enqueueGeneration,
    enqueueDebouncedGeneration,
    queue: {
      enqueueGeneration,
      enqueueDebouncedGeneration,
    } as unknown as RecoQueue,
  };
}

/** UUID-shaped fixture ids: `artistIds`/`albumIds` are now validated as UUIDs
 * before ever reaching the (fake) Prisma client. */
const ARTIST_1_ID = "11111111-1111-4111-8111-111111111111";
const ARTIST_2_ID = "22222222-2222-4222-8222-222222222222";
const ALBUM_1_ID = "33333333-3333-4333-8333-333333333333";
const ALBUM_2_ID = "44444444-4444-4444-8444-444444444444";
const ARTIST_GHOST_ID = "99999999-9999-4999-8999-999999999999";

/**
 * P2002 built with the REAL `@prisma/adapter-pg` driver-adapter error shape
 * (fields live on `meta.driverAdapterError.cause.constraint.fields`, NOT the
 * classic `meta.target` this client never populates — Decision #14, reused
 * from `profile.service.spec.ts` / `clerk-webhook.service.spec.ts`).
 */
function artistFavoriteConflict(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "Unique constraint failed on the fields: (`userId`,`artistId`)",
    {
      code: "P2002",
      clientVersion: "test",
      meta: {
        driverAdapterError: {
          cause: {
            kind: "UniqueConstraintViolation",
            constraint: { fields: ["userId", "artistId"] },
          },
        },
      },
    },
  );
}

/**
 * In-memory Prisma stand-in honouring the exact query shapes OnboardingService
 * uses, so preference capture + the completion gate are proven deterministically
 * without a live Postgres — matching the PR1-3 no-docker sandbox convention.
 *
 * The genre catalog is upserted by slug (self-provided taxonomy), while artists
 * and albums must reference pre-seeded catalog rows. Composite-PK preference
 * tables are keyed `${userId}:${refId}` to mirror the real `@@id([userId, …])`.
 */
interface Ref {
  id: string;
  name?: string;
  title?: string;
  imageUrl?: string | null;
  coverUrl?: string | null;
  primaryArtistName?: string;
  /** Album fixtures only: links the album back to its primary artist, so the
   * genre-suggestion fakes below can join artist -> album -> genre tag. */
  primaryArtistId?: string;
}

interface GenreRow {
  id: string;
  slug: string;
  name: string;
}

function createFakePrisma(): {
  service: PrismaService;
  users: Map<string, string>; // clerkUserId -> local id
  artists: Map<string, Ref>;
  albums: Map<string, Ref>;
  genres: Map<string, GenreRow>; // slug -> row
  albumGenreTags: Map<string, Set<string>>; // albumId -> genre slugs
  genrePrefs: Map<string, { userId: string; genreId: string }>;
  artistFavs: Map<string, { userId: string; artistId: string; rank: number }>;
  albumFavs: Map<string, { userId: string; albumId: string; rank: number }>;
  /** Test-only trigger: makes the NEXT `userArtistFavorite.createMany` throw a
   * P2002, simulating a concurrent/overlapping submission racing this one. */
  triggerArtistConflictOnce: () => void;
  /** Tags an album (already present in `albums`) with genre slugs, mirroring
   * the real `AlbumGenre` join table for `suggestArtists`/`suggestAlbums`. */
  tagAlbumGenres: (albumId: string, slugs: string[]) => void;
} {
  const users = new Map<string, string>();
  const artists = new Map<string, Ref>();
  const albums = new Map<string, Ref>();
  const genres = new Map<string, GenreRow>();
  const albumGenreTags = new Map<string, Set<string>>();
  const genrePrefs = new Map<string, { userId: string; genreId: string }>();
  const artistFavs = new Map<
    string,
    { userId: string; artistId: string; rank: number }
  >();
  const albumFavs = new Map<
    string,
    { userId: string; albumId: string; rank: number }
  >();
  let genreSeq = 0;
  let forceArtistConflict = false;

  const client = {
    async $transaction<T>(fn: (tx: typeof client) => Promise<T>): Promise<T> {
      // Snapshot-and-restore models Postgres rollback: a throw mid-callback
      // undoes any writes already applied, so a validation failure leaves NO
      // partial preferences behind.
      const snapshots = [genrePrefs, artistFavs, albumFavs, genres].map(
        (map) => new Map([...map].map(([k, v]) => [k, { ...v }])),
      );
      try {
        return await fn(client);
      } catch (err) {
        [genrePrefs, artistFavs, albumFavs, genres].forEach((map, index) => {
          map.clear();
          for (const [k, v] of snapshots[index]) {
            (map as Map<string, unknown>).set(k, v);
          }
        });
        throw err;
      }
    },
    user: {
      async findUnique(args: {
        where: { clerkUserId: string };
      }): Promise<{ id: string } | null> {
        const id = users.get(args.where.clerkUserId);
        return id ? { id } : null;
      },
    },
    genre: {
      async upsert(args: {
        where: { slug: string };
        create: { slug: string; name: string };
      }): Promise<{ id: string }> {
        const existing = genres.get(args.where.slug);
        if (existing) {
          return { id: existing.id };
        }
        const row: GenreRow = {
          id: `genre_${++genreSeq}`,
          slug: args.create.slug,
          name: args.create.name,
        };
        genres.set(row.slug, row);
        return { id: row.id };
      },
    },
    artist: {
      async findMany(args: {
        where: {
          id?: { in: string[] };
          name?: { contains: string };
          albums?: {
            some: { genres: { some: { genre: { slug: { in: string[] } } } } };
          };
        };
      }): Promise<Ref[]> {
        if (args.where.id) {
          return args.where.id.in
            .filter((id) => artists.has(id))
            .map((id) => ({ id, name: artists.get(id)?.name }));
        }
        if (args.where.albums) {
          const slugs = new Set(
            args.where.albums.some.genres.some.genre.slug.in,
          );
          return [...artists.values()]
            .filter((artist) =>
              [...albums.values()].some(
                (album) =>
                  album.primaryArtistId === artist.id &&
                  [...(albumGenreTags.get(album.id) ?? [])].some((slug) =>
                    slugs.has(slug),
                  ),
              ),
            )
            .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""))
            .map((artist) => ({
              id: artist.id,
              name: artist.name,
              imageUrl: artist.imageUrl ?? null,
            }));
        }
        const needle = args.where.name?.contains.toLowerCase() ?? "";
        return [...artists.values()].filter((a) =>
          (a.name ?? "").toLowerCase().includes(needle),
        );
      },
    },
    album: {
      async findMany(args: {
        where: {
          id?: { in: string[] };
          title?: { contains: string };
          genres?: { some: { genre: { slug: { in: string[] } } } };
        };
      }): Promise<Ref[]> {
        if (args.where.id) {
          return args.where.id.in
            .filter((id) => albums.has(id))
            .map((id) => ({ id }));
        }
        if (args.where.genres) {
          const slugs = new Set(args.where.genres.some.genre.slug.in);
          return [...albums.values()]
            .filter((a) =>
              [...(albumGenreTags.get(a.id) ?? [])].some((slug) =>
                slugs.has(slug),
              ),
            )
            .map((a) => ({
              ...a,
              primaryArtist: {
                id: a.primaryArtistId ?? "unknown-artist",
                name: a.primaryArtistName ?? "Unknown",
              },
            }));
        }
        const needle = args.where.title?.contains.toLowerCase() ?? "";
        return [...albums.values()]
          .filter((a) => (a.title ?? "").toLowerCase().includes(needle))
          .map((a) => ({
            ...a,
            primaryArtist: {
              id: a.primaryArtistId ?? "unknown-artist",
              name: a.primaryArtistName ?? "Unknown",
            },
          }));
      },
    },
    userGenrePreference: {
      async count(args: { where: { userId: string } }): Promise<number> {
        return [...genrePrefs.values()].filter(
          (r) => r.userId === args.where.userId,
        ).length;
      },
      async deleteMany(args: {
        where: { userId: string };
      }): Promise<{ count: number }> {
        let count = 0;
        for (const [k, v] of genrePrefs) {
          if (v.userId === args.where.userId) {
            genrePrefs.delete(k);
            count += 1;
          }
        }
        return { count };
      },
      async createMany(args: {
        data: { userId: string; genreId: string }[];
      }): Promise<{ count: number }> {
        for (const row of args.data) {
          genrePrefs.set(`${row.userId}:${row.genreId}`, row);
        }
        return { count: args.data.length };
      },
    },
    userArtistFavorite: {
      async count(args: { where: { userId: string } }): Promise<number> {
        return [...artistFavs.values()].filter(
          (r) => r.userId === args.where.userId,
        ).length;
      },
      async deleteMany(args: {
        where: { userId: string };
      }): Promise<{ count: number }> {
        let count = 0;
        for (const [k, v] of artistFavs) {
          if (v.userId === args.where.userId) {
            artistFavs.delete(k);
            count += 1;
          }
        }
        return { count };
      },
      async createMany(args: {
        data: { userId: string; artistId: string; rank: number }[];
      }): Promise<{ count: number }> {
        if (forceArtistConflict) {
          forceArtistConflict = false;
          throw artistFavoriteConflict();
        }
        for (const row of args.data) {
          artistFavs.set(`${row.userId}:${row.artistId}`, row);
        }
        return { count: args.data.length };
      },
    },
    userAlbumFavorite: {
      async count(args: { where: { userId: string } }): Promise<number> {
        return [...albumFavs.values()].filter(
          (r) => r.userId === args.where.userId,
        ).length;
      },
      async deleteMany(args: {
        where: { userId: string };
      }): Promise<{ count: number }> {
        let count = 0;
        for (const [k, v] of albumFavs) {
          if (v.userId === args.where.userId) {
            albumFavs.delete(k);
            count += 1;
          }
        }
        return { count };
      },
      async createMany(args: {
        data: { userId: string; albumId: string; rank: number }[];
      }): Promise<{ count: number }> {
        for (const row of args.data) {
          albumFavs.set(`${row.userId}:${row.albumId}`, row);
        }
        return { count: args.data.length };
      },
    },
  };

  return {
    service: { client } as unknown as PrismaService,
    users,
    artists,
    albums,
    genres,
    albumGenreTags,
    genrePrefs,
    artistFavs,
    albumFavs,
    triggerArtistConflictOnce: () => {
      forceArtistConflict = true;
    },
    tagAlbumGenres: (albumId: string, slugs: string[]) => {
      albumGenreTags.set(albumId, new Set(slugs));
    },
  };
}

describe("OnboardingService", () => {
  let service: OnboardingService;
  let fake: ReturnType<typeof createFakePrisma>;
  let recoQueue: ReturnType<typeof createRecoQueueStub>;

  beforeEach(() => {
    fake = createFakePrisma();
    recoQueue = createRecoQueueStub();
    fake.users.set("clerk_1", "local_1");
    fake.artists.set(ARTIST_1_ID, { id: ARTIST_1_ID, name: "Radiohead" });
    fake.artists.set(ARTIST_2_ID, { id: ARTIST_2_ID, name: "Portishead" });
    fake.albums.set(ALBUM_1_ID, { id: ALBUM_1_ID, title: "OK Computer" });
    service = new OnboardingService(fake.service, recoQueue.queue);
  });

  it("serves the fixed genre taxonomy", () => {
    const genres = service.listGenres();
    expect(genres.length).toBeGreaterThanOrEqual(3);
    expect(genres.map((g) => g.slug)).toContain("rock");
  });

  it("includes a non-empty category and descriptor for every genre in the taxonomy", () => {
    const genres = service.listGenres();
    expect(genres.length).toBe(18);
    for (const genre of genres) {
      expect(typeof genre.category).toBe("string");
      expect(genre.category.length).toBeGreaterThan(0);
      expect(typeof genre.descriptor).toBe("string");
      expect(genre.descriptor.length).toBeGreaterThan(0);
    }
  });

  it("reports incomplete for a fresh user", async () => {
    const status = await service.getStatus("clerk_1");
    expect(status).toEqual({
      complete: false,
      genreCount: 0,
      artistCount: 0,
      albumCount: 0,
    });
  });

  it("persists sufficient selections and marks onboarding complete", async () => {
    const status = await service.complete("clerk_1", {
      genreSlugs: ["rock", "jazz", "electronic"],
      artistIds: [ARTIST_1_ID],
    });

    expect(status.complete).toBe(true);
    expect(status.genreCount).toBe(3);
    expect(status.artistCount).toBe(1);
    // Genres were upserted into the catalog by slug (empty-catalog safe).
    expect(fake.genres.has("rock")).toBe(true);
    expect(fake.genrePrefs.size).toBe(3);
    expect(fake.artistFavs.size).toBe(1);
  });

  it("triggers recommendation generation for the local user on completion (PR11 cold-start trigger)", async () => {
    await service.complete("clerk_1", {
      genreSlugs: ["rock", "jazz", "electronic"],
      artistIds: [ARTIST_1_ID],
    });

    expect(recoQueue.enqueueGeneration).toHaveBeenCalledWith("local_1");
  });

  it("does not fail onboarding when the recommendation trigger throws (best-effort)", async () => {
    recoQueue.enqueueGeneration.mockRejectedValueOnce(new Error("redis down"));

    const status = await service.complete("clerk_1", {
      genreSlugs: ["rock", "jazz", "electronic"],
      artistIds: [ARTIST_1_ID],
    });

    // Onboarding still completes even though the (derived, non-critical)
    // recommendation enqueue failed.
    expect(status.complete).toBe(true);
  });

  it("accepts up to 4 optional albums", async () => {
    fake.albums.set(ALBUM_2_ID, { id: ALBUM_2_ID, title: "In Rainbows" });

    const status = await service.complete("clerk_1", {
      genreSlugs: ["rock", "jazz", "electronic"],
      artistIds: [ARTIST_1_ID],
      albumIds: [ALBUM_1_ID, ALBUM_2_ID],
    });

    expect(status.albumCount).toBe(2);
  });

  it("blocks completion with fewer than 3 genres and writes nothing", async () => {
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz"],
        artistIds: [ARTIST_1_ID],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(fake.genrePrefs.size).toBe(0);
    expect(fake.artistFavs.size).toBe(0);
    const status = await service.getStatus("clerk_1");
    expect(status.complete).toBe(false);
  });

  it("blocks completion with no artist", async () => {
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz", "electronic"],
        artistIds: [],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fake.genrePrefs.size).toBe(0);
  });

  it("rejects more than 4 albums", async () => {
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz", "electronic"],
        artistIds: [ARTIST_1_ID],
        albumIds: [
          "10000000-0000-4000-8000-000000000001",
          "10000000-0000-4000-8000-000000000002",
          "10000000-0000-4000-8000-000000000003",
          "10000000-0000-4000-8000-000000000004",
          "10000000-0000-4000-8000-000000000005",
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("rejects more than MAX_ARTISTS favorite artists", async () => {
    const tooManyArtistIds = Array.from(
      { length: 21 },
      (_, i) => `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz", "electronic"],
        artistIds: tooManyArtistIds,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("accepts a raw artistIds array with duplicates that dedupes to at most MAX_ARTISTS unique ids", async () => {
    // 25 raw ids, 10 of them repeats of the first 10 → 15 unique ids, which
    // is within MAX_ARTISTS (20). The catalog only needs to know about the
    // ids that are actually unique/present; unknown ones are seeded here so
    // the request succeeds end-to-end and proves the *cap* check (not the
    // catalog-existence check) is what's under test.
    const uniqueArtistIds = Array.from(
      { length: 15 },
      (_, i) => `30000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    for (const id of uniqueArtistIds) {
      fake.artists.set(id, { id, name: `Artist ${id}` });
    }
    const duplicatedRawArtistIds = [
      ...uniqueArtistIds,
      ...uniqueArtistIds.slice(0, 10),
    ];
    expect(duplicatedRawArtistIds.length).toBe(25);

    const status = await service.complete("clerk_1", {
      genreSlugs: ["rock", "jazz", "electronic"],
      artistIds: duplicatedRawArtistIds,
    });

    expect(status.artistCount).toBe(15);
    expect(fake.artistFavs.size).toBe(15);
  });

  it("rejects an unknown genre slug", async () => {
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz", "not-a-genre"],
        artistIds: [ARTIST_1_ID],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("rejects a favorite artist that is not in the catalog", async () => {
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz", "electronic"],
        artistIds: [ARTIST_GHOST_ID],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Nothing persisted — the transaction rolled back the genre upserts too.
    expect(fake.genrePrefs.size).toBe(0);
  });

  it("rejects a malformed (non-UUID) artist id before querying the catalog", async () => {
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz", "electronic"],
        artistIds: ["not-a-uuid"],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fake.genrePrefs.size).toBe(0);
  });

  it("rejects a malformed (non-UUID) album id before querying the catalog", async () => {
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz", "electronic"],
        artistIds: [ARTIST_1_ID],
        albumIds: ["also-not-a-uuid"],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fake.genrePrefs.size).toBe(0);
  });

  it("returns a clean, retryable conflict on a concurrent P2002 instead of a raw 500", async () => {
    fake.triggerArtistConflictOnce();
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "jazz", "electronic"],
        artistIds: [ARTIST_1_ID],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    // The transaction rolled back — nothing partially persisted.
    expect(fake.genrePrefs.size).toBe(0);
    expect(fake.artistFavs.size).toBe(0);
  });

  it("is idempotent: re-submitting replaces prior selections", async () => {
    await service.complete("clerk_1", {
      genreSlugs: ["rock", "jazz", "electronic"],
      artistIds: [ARTIST_1_ID],
    });
    const status = await service.complete("clerk_1", {
      genreSlugs: ["pop", "metal", "folk"],
      artistIds: [ARTIST_1_ID, ARTIST_2_ID],
    });

    expect(status.genreCount).toBe(3);
    expect(status.artistCount).toBe(2);
    expect(fake.genrePrefs.size).toBe(3);
  });

  it("de-duplicates repeated slugs before counting the minimum", async () => {
    await expect(
      service.complete("clerk_1", {
        genreSlugs: ["rock", "rock", "rock"],
        artistIds: [ARTIST_1_ID],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("throws NotFound when the session has no local user", async () => {
    await expect(service.getStatus("clerk_missing")).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("returns an empty artist search gracefully (empty catalog / blank query)", async () => {
    expect(await service.searchArtists("   ")).toEqual([]);
    expect(await service.searchAlbums("nothing-here")).toEqual([]);
  });

  describe("suggestArtists / suggestAlbums", () => {
    const JAZZ_ALBUM_ID = "55555555-5555-4555-8555-555555555555";
    const ROCK_ALBUM_ID = "66666666-6666-4666-8666-666666666666";

    beforeEach(() => {
      // ARTIST_1 (Radiohead) has a rock album; ARTIST_2 (Portishead) has a
      // jazz album — genre-tagged via the fake `AlbumGenre` join.
      fake.albums.set(ROCK_ALBUM_ID, {
        id: ROCK_ALBUM_ID,
        title: "OK Computer",
        coverUrl: "https://example.test/ok-computer.jpg",
        primaryArtistName: "Radiohead",
        primaryArtistId: ARTIST_1_ID,
      });
      fake.albums.set(JAZZ_ALBUM_ID, {
        id: JAZZ_ALBUM_ID,
        title: "Dummy",
        coverUrl: "https://example.test/dummy.jpg",
        primaryArtistName: "Portishead",
        primaryArtistId: ARTIST_2_ID,
      });
      fake.tagAlbumGenres(ROCK_ALBUM_ID, ["rock"]);
      fake.tagAlbumGenres(JAZZ_ALBUM_ID, ["jazz"]);
    });

    it("suggestArtists returns [] immediately for an empty genre list", async () => {
      expect(await service.suggestArtists([])).toEqual([]);
    });

    it("suggestAlbums returns [] immediately for an empty genre list", async () => {
      expect(await service.suggestAlbums([])).toEqual([]);
    });

    it("suggestArtists returns artists whose primary-artist album is tagged with a selected genre", async () => {
      const results = await service.suggestArtists(["rock"]);
      expect(results).toEqual([
        { id: ARTIST_1_ID, name: "Radiohead", imageUrl: null },
      ]);
    });

    it("suggestAlbums returns albums tagged with a selected genre, in the search-result shape", async () => {
      const results = await service.suggestAlbums(["jazz"]);
      expect(results).toEqual([
        {
          id: JAZZ_ALBUM_ID,
          title: "Dummy",
          coverUrl: "https://example.test/dummy.jpg",
          primaryArtistId: ARTIST_2_ID,
          primaryArtistName: "Portishead",
        },
      ]);
    });

    it("searchAlbums returns each album's primary artist id", async () => {
      const results = await service.searchAlbums("computer");
      expect(results).toContainEqual(
        expect.objectContaining({
          id: ROCK_ALBUM_ID,
          primaryArtistId: ARTIST_1_ID,
          primaryArtistName: "Radiohead",
        }),
      );
    });

    it("suggestArtists/suggestAlbums match across multiple selected genres", async () => {
      const artists = await service.suggestArtists(["rock", "jazz"]);
      expect(artists.map((a) => a.id).sort()).toEqual(
        [ARTIST_1_ID, ARTIST_2_ID].sort(),
      );

      const albums = await service.suggestAlbums(["rock", "jazz"]);
      expect(albums.map((a) => a.id).sort()).toEqual(
        [ROCK_ALBUM_ID, JAZZ_ALBUM_ID].sort(),
      );
    });

    it("drops unknown genre slugs rather than erroring, and returns [] when none are known", async () => {
      // Mixed known + unknown: the unknown slug is ignored, the known one still matches.
      expect(await service.suggestArtists(["rock", "not-a-genre"])).toEqual([
        { id: ARTIST_1_ID, name: "Radiohead", imageUrl: null },
      ]);

      // All-unknown: nothing survives validation, so this short-circuits to [].
      expect(await service.suggestAlbums(["not-a-genre", "also-fake"])).toEqual(
        [],
      );
    });

    it("suggestArtists returns [] when no album is tagged with the selected genre", async () => {
      expect(await service.suggestArtists(["metal"])).toEqual([]);
    });
  });
});
