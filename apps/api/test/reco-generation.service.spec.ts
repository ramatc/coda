import { beforeEach, describe, expect, it } from "vitest";
import { RecommendationStatus } from "@coda/db";
import {
  RecoGenerationService,
  scoreCandidate,
  type TasteProfile,
} from "../src/recommendations/reco-generation.service.js";
import {
  CANDIDATE_LIMIT,
  MAX_ACTIVE_RECOMMENDATIONS,
} from "../src/recommendations/recommendations.constants.js";
import type { PrismaService } from "../src/prisma/prisma.service.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";

const GENRE_ROCK = "aaaaaaaa-0000-4000-8000-000000000001";
const GENRE_JAZZ = "aaaaaaaa-0000-4000-8000-000000000002";
const GENRE_POP = "aaaaaaaa-0000-4000-8000-000000000003";

const FAV_ARTIST = "bbbbbbbb-0000-4000-8000-000000000001";
const OTHER_ARTIST = "bbbbbbbb-0000-4000-8000-000000000002";

const ALBUM_MATCH = "cccccccc-0000-4000-8000-000000000001"; // rock + fav artist
const ALBUM_GENRE_ONLY = "cccccccc-0000-4000-8000-000000000002"; // rock, most popular
const ALBUM_OTHER_GENRE = "cccccccc-0000-4000-8000-000000000003"; // pop only (off-taste)
const ALBUM_LISTENED = "cccccccc-0000-4000-8000-000000000004"; // rock, already listened
const ALBUM_DISMISSED = "cccccccc-0000-4000-8000-000000000005"; // rock, dismissed
const ALBUM_STALE = "cccccccc-0000-4000-8000-000000000006"; // pre-existing ACTIVE, off-taste

interface AlbumFixture {
  id: string;
  popularityScore: number;
  primaryArtistId: string;
  genres: { genreId: string; weight: number }[];
}

interface RecoRow {
  id: string;
  userId: string;
  albumId: string;
  score: number;
  reason: unknown;
  status: RecommendationStatus;
  generatedAt: Date;
}

/**
 * In-memory Prisma stand-in honouring exactly the reads/writes
 * {@link RecoGenerationService} issues: the taste + exclusion `findMany`s, the
 * genre-prefiltered candidate `album.findMany`, `genre.findMany`, and the
 * prune+upsert `$transaction`. Proves generation deterministically without a
 * live Postgres (PR1-10 no-docker sandbox convention).
 */
function createFakePrisma() {
  const genrePrefs: { genreId: string; weight: number }[] = [];
  const artistFavorites: { artistId: string }[] = [];
  const albumFavorites: { albumId: string }[] = [];
  const ratings: { albumId: string; score: number }[] = [];
  const listens: { albumId: string }[] = [];
  const wantToListen: { albumId: string }[] = [];
  const albums: AlbumFixture[] = [];
  const genres = new Map<string, string>();
  const recos = new Map<string, RecoRow>();
  let seq = 0;

  const client = {
    userGenrePreference: {
      findMany: async () => genrePrefs.map((p) => ({ ...p })),
    },
    userArtistFavorite: {
      findMany: async () => artistFavorites.map((a) => ({ ...a })),
    },
    userAlbumFavorite: {
      findMany: async () => albumFavorites.map((a) => ({ ...a })),
    },
    rating: {
      findMany: async () => ratings.map((r) => ({ ...r })),
    },
    listen: {
      findMany: async () => listens.map((l) => ({ ...l })),
    },
    wantToListen: {
      findMany: async () => wantToListen.map((w) => ({ ...w })),
    },
    genre: {
      findMany: async (args: { where: { id: { in: string[] } } }) =>
        args.where.id.in
          .filter((id) => genres.has(id))
          .map((id) => ({ id, name: genres.get(id) as string })),
    },
    recommendation: {
      findMany: async (args: {
        where: { userId: string; status?: RecommendationStatus };
      }) =>
        [...recos.values()]
          .filter(
            (r) =>
              r.userId === args.where.userId &&
              (args.where.status === undefined ||
                r.status === args.where.status),
          )
          .map((r) => ({ albumId: r.albumId })),
      deleteMany: async (args: {
        where: {
          userId: string;
          status?: RecommendationStatus;
          albumId?: { notIn: string[] };
        };
      }) => {
        let count = 0;
        for (const [key, row] of [...recos]) {
          if (row.userId !== args.where.userId) continue;
          if (args.where.status && row.status !== args.where.status) continue;
          if (
            args.where.albumId?.notIn &&
            args.where.albumId.notIn.includes(row.albumId)
          ) {
            continue;
          }
          recos.delete(key);
          count += 1;
        }
        return { count };
      },
    },
    // Fake of the bulk-upsert raw SQL `persist()`/`upsertBatch()` issue
    // (judgment-day fix, round 2): `$executeRaw` is invoked as a tagged
    // template, so this receives the strings array followed by the
    // interpolated values IN ORDER — `userId`, then the parallel
    // `albumIds`/`scores`/`reasons` arrays — and reproduces the same
    // insert-or-update-by-(userId,albumId) semantics the real `INSERT ...
    // ON CONFLICT` statement performs, without needing a live Postgres.
    $executeRaw: async (
      _strings: TemplateStringsArray,
      userId: string,
      albumIds: string[],
      scores: number[],
      reasons: string[],
    ) => {
      albumIds.forEach((albumId, index) => {
        const key = `${userId}:${albumId}`;
        const reason = JSON.parse(reasons[index]) as unknown;
        const existing = recos.get(key);
        if (existing) {
          existing.score = scores[index];
          existing.reason = reason;
          existing.status = RecommendationStatus.ACTIVE;
          existing.generatedAt = new Date();
          return;
        }
        seq += 1;
        recos.set(key, {
          id: `rec-${seq}`,
          userId,
          albumId,
          score: scores[index],
          reason,
          status: RecommendationStatus.ACTIVE,
          generatedAt: new Date(),
        });
      });
      return albumIds.length;
    },
    album: {
      count: async (args: {
        where: { genres: { some: { genreId: { in: string[] } } } };
      }) => {
        const set = args.where.genres.some.genreId.in;
        return albums.filter((a) =>
          a.genres.some((g) => set.includes(g.genreId)),
        ).length;
      },
      findMany: async (args: {
        where?: {
          id?: { in?: string[]; notIn?: string[]; gte?: string; lt?: string };
          genres?: { some: { genreId: { in: string[] } } };
        };
        orderBy?: { popularityScore?: "desc"; id?: "asc" };
        take?: number;
      }) => {
        const where = args.where ?? {};
        let rows = [...albums];
        if (where.id?.in) {
          rows = rows.filter((a) => where.id?.in?.includes(a.id));
        }
        if (where.genres?.some?.genreId?.in) {
          const set = where.genres.some.genreId.in;
          rows = rows.filter((a) =>
            a.genres.some((g) => set.includes(g.genreId)),
          );
        }
        if (where.id?.notIn) {
          rows = rows.filter((a) => !where.id?.notIn?.includes(a.id));
        }
        const { gte, lt } = where.id ?? {};
        if (gte !== undefined) {
          rows = rows.filter((a) => a.id >= gte);
        }
        if (lt !== undefined) {
          rows = rows.filter((a) => a.id < lt);
        }
        if (args.orderBy?.id === "asc") {
          rows.sort((a, b) => (a.id < b.id ? -1 : 1));
        }
        if (args.orderBy?.popularityScore === "desc") {
          rows.sort((a, b) => b.popularityScore - a.popularityScore);
        }
        if (args.take) {
          rows = rows.slice(0, args.take);
        }
        return rows.map((a) => ({
          id: a.id,
          popularityScore: a.popularityScore,
          primaryArtistId: a.primaryArtistId,
          genres: a.genres.map((g) => ({ ...g })),
        }));
      },
    },
    $transaction: async <T>(
      fn: (tx: typeof client) => Promise<T>,
    ): Promise<T> => fn(client),
  };

  return {
    prisma: { client } as unknown as PrismaService,
    genrePrefs,
    artistFavorites,
    albumFavorites,
    ratings,
    listens,
    wantToListen,
    albums,
    genres,
    recos,
  };
}

/** Seeds a standard rock/jazz taste + a rock catalog, minus off-taste noise. */
function seedCatalog(fake: ReturnType<typeof createFakePrisma>): void {
  fake.genres.set(GENRE_ROCK, "Rock");
  fake.genres.set(GENRE_JAZZ, "Jazz");
  fake.genres.set(GENRE_POP, "Pop");
  fake.genrePrefs.push(
    { genreId: GENRE_ROCK, weight: 1 },
    { genreId: GENRE_JAZZ, weight: 1 },
  );
  fake.artistFavorites.push({ artistId: FAV_ARTIST });

  fake.albums.push(
    {
      id: ALBUM_MATCH,
      popularityScore: 50,
      primaryArtistId: FAV_ARTIST,
      genres: [{ genreId: GENRE_ROCK, weight: 1 }],
    },
    {
      id: ALBUM_GENRE_ONLY,
      popularityScore: 100,
      primaryArtistId: OTHER_ARTIST,
      genres: [{ genreId: GENRE_ROCK, weight: 1 }],
    },
    {
      id: ALBUM_OTHER_GENRE,
      popularityScore: 80,
      primaryArtistId: OTHER_ARTIST,
      genres: [{ genreId: GENRE_POP, weight: 1 }],
    },
    {
      id: ALBUM_LISTENED,
      popularityScore: 90,
      primaryArtistId: OTHER_ARTIST,
      genres: [{ genreId: GENRE_ROCK, weight: 1 }],
    },
    {
      id: ALBUM_DISMISSED,
      popularityScore: 95,
      primaryArtistId: OTHER_ARTIST,
      genres: [{ genreId: GENRE_ROCK, weight: 1 }],
    },
  );
}

/** The album ids of the user's ACTIVE recommendations after a run. */
function activeAlbumIds(fake: ReturnType<typeof createFakePrisma>): string[] {
  return [...fake.recos.values()]
    .filter((r) => r.status === RecommendationStatus.ACTIVE)
    .map((r) => r.albumId);
}

describe("RecoGenerationService", () => {
  let fake: ReturnType<typeof createFakePrisma>;
  let service: RecoGenerationService;

  beforeEach(() => {
    fake = createFakePrisma();
    service = new RecoGenerationService(fake.prisma);
  });

  it("gives a cold-start user (preferences, no activity) recommendations from genre + popularity", async () => {
    seedCatalog(fake);

    const result = await service.generateForUser(USER_ID);

    expect(result.generated).toBeGreaterThan(0);
    const ids = activeAlbumIds(fake);
    // Both rock albums are recommended; the off-taste pop album is not.
    expect(ids).toContain(ALBUM_MATCH);
    expect(ids).toContain(ALBUM_GENRE_ONLY);
    expect(ids).not.toContain(ALBUM_OTHER_GENRE);
  });

  it("ranks a genre+artist match above a merely popular genre match", async () => {
    seedCatalog(fake);

    await service.generateForUser(USER_ID);

    const match = [...fake.recos.values()].find(
      (r) => r.albumId === ALBUM_MATCH,
    );
    const genreOnly = [...fake.recos.values()].find(
      (r) => r.albumId === ALBUM_GENRE_ONLY,
    );
    expect(match).toBeDefined();
    expect(genreOnly).toBeDefined();
    // Artist affinity (0.35) outweighs the popularity edge (0.15) the other
    // album has, so the fav-artist album scores higher despite lower popularity.
    expect((match as RecoRow).score).toBeGreaterThan(
      (genreOnly as RecoRow).score,
    );
    // The reason carries the matched genre name + the artist-match flag.
    expect((match as RecoRow).reason).toMatchObject({
      topGenre: "Rock",
      matchedArtist: true,
    });
  });

  it("excludes albums the user already listened to or rated", async () => {
    seedCatalog(fake);
    fake.listens.push({ albumId: ALBUM_LISTENED });
    fake.ratings.push({ albumId: ALBUM_GENRE_ONLY, score: 4 });

    await service.generateForUser(USER_ID);

    const ids = activeAlbumIds(fake);
    expect(ids).not.toContain(ALBUM_LISTENED);
    expect(ids).not.toContain(ALBUM_GENRE_ONLY);
    expect(ids).toContain(ALBUM_MATCH);
  });

  it("excludes albums the user saved to want-to-listen, and re-admits them once unsaved", async () => {
    seedCatalog(fake);
    fake.wantToListen.push({ albumId: ALBUM_MATCH });

    await service.generateForUser(USER_ID);
    expect(activeAlbumIds(fake)).not.toContain(ALBUM_MATCH);

    fake.wantToListen.length = 0;
    await service.generateForUser(USER_ID);
    expect(activeAlbumIds(fake)).toContain(ALBUM_MATCH);
  });

  it("reports `generated` when it produced recommendations", async () => {
    seedCatalog(fake);

    const result = await service.generateForUser(USER_ID);

    expect(result.outcome).toBe("generated");
  });

  it("reports `no_taste` for a user with no genre preferences", async () => {
    const result = await service.generateForUser(USER_ID);

    expect(result.outcome).toBe("no_taste");
  });

  it("reports `no_candidates` when the catalog has nothing in the user's genres", async () => {
    fake.genres.set(GENRE_ROCK, "Rock");
    fake.genrePrefs.push({ genreId: GENRE_ROCK, weight: 1 });

    const result = await service.generateForUser(USER_ID);

    expect(result.outcome).toBe("no_candidates");
  });

  it("reports `exhausted` when every matching album is already listened/rated/saved/dismissed", async () => {
    fake.genres.set(GENRE_ROCK, "Rock");
    fake.genrePrefs.push({ genreId: GENRE_ROCK, weight: 1 });
    fake.albums.push({
      id: ALBUM_MATCH,
      popularityScore: 50,
      primaryArtistId: OTHER_ARTIST,
      genres: [{ genreId: GENRE_ROCK, weight: 1 }],
    });
    fake.wantToListen.push({ albumId: ALBUM_MATCH });

    const result = await service.generateForUser(USER_ID);

    expect(result.outcome).toBe("exhausted");
  });

  it("never re-surfaces a dismissed album, and leaves the dismissal intact", async () => {
    seedCatalog(fake);
    fake.recos.set(`${USER_ID}:${ALBUM_DISMISSED}`, {
      id: "rec-dismissed",
      userId: USER_ID,
      albumId: ALBUM_DISMISSED,
      score: 0.9,
      reason: null,
      status: RecommendationStatus.DISMISSED,
      generatedAt: new Date(),
    });

    await service.generateForUser(USER_ID);

    expect(activeAlbumIds(fake)).not.toContain(ALBUM_DISMISSED);
    // The DISMISSED row is untouched by the prune (only ACTIVE rows are pruned).
    expect(fake.recos.get(`${USER_ID}:${ALBUM_DISMISSED}`)?.status).toBe(
      RecommendationStatus.DISMISSED,
    );
  });

  it("prunes a stale ACTIVE recommendation that fell out of the top set", async () => {
    seedCatalog(fake);
    fake.albums.push({
      id: ALBUM_STALE,
      popularityScore: 10,
      primaryArtistId: OTHER_ARTIST,
      genres: [{ genreId: GENRE_POP, weight: 1 }], // off-taste → not a candidate
    });
    fake.recos.set(`${USER_ID}:${ALBUM_STALE}`, {
      id: "rec-stale",
      userId: USER_ID,
      albumId: ALBUM_STALE,
      score: 0.1,
      reason: null,
      status: RecommendationStatus.ACTIVE,
      generatedAt: new Date(),
    });

    const result = await service.generateForUser(USER_ID);

    expect(result.pruned).toBeGreaterThan(0);
    expect(activeAlbumIds(fake)).not.toContain(ALBUM_STALE);
  });

  it("generates nothing for a user with no genre preferences (not onboarded)", async () => {
    // No genre prefs, no favorites — no taste signal to score against.
    fake.albums.push({
      id: ALBUM_GENRE_ONLY,
      popularityScore: 100,
      primaryArtistId: OTHER_ARTIST,
      genres: [{ genreId: GENRE_ROCK, weight: 1 }],
    });

    const result = await service.generateForUser(USER_ID);

    expect(result.generated).toBe(0);
    expect(activeAlbumIds(fake)).toHaveLength(0);
  });

  /** A deterministic UUID-shaped id, unique per (group, n). */
  function fixtureId(group: string, n: number): string {
    return `${group.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
  }

  function seedRockAlbums(
    group: string,
    count: number,
    overrides: (n: number) => Partial<AlbumFixture> = () => ({}),
  ): string[] {
    return Array.from({ length: count }, (_, n) => {
      const id = fixtureId(group, n);
      fake.albums.push({
        id,
        popularityScore: 100,
        primaryArtistId: `artist-${group}-${n}`,
        genres: [{ genreId: GENRE_ROCK, weight: 1 }],
        ...overrides(n),
      });
      return id;
    });
  }

  it("does not let one artist take every slot", async () => {
    fake.genrePrefs.push({ genreId: GENRE_ROCK, weight: 1 });
    fake.artistFavorites.push({ artistId: FAV_ARTIST });
    seedRockAlbums("d", 60, () => ({ primaryArtistId: FAV_ARTIST }));
    const others = seedRockAlbums("e", 60);

    await service.generateForUser(USER_ID);

    const ids = activeAlbumIds(fake);
    expect(ids).toHaveLength(MAX_ACTIVE_RECOMMENDATIONS);
    expect(ids.filter((id) => others.includes(id))).toHaveLength(40);
  });

  it("reserves a fifth of the list for albums beyond the popular pool", async () => {
    fake.genrePrefs.push({ genreId: GENRE_ROCK, weight: 1 });
    seedRockAlbums("d", CANDIDATE_LIMIT);
    const obscure = seedRockAlbums("e", 30, () => ({ popularityScore: 0 }));

    await service.generateForUser(USER_ID);

    const active = [...fake.recos.values()];
    const explored = active.filter((r) => obscure.includes(r.albumId));
    expect(active).toHaveLength(MAX_ACTIVE_RECOMMENDATIONS);
    expect(explored).toHaveLength(MAX_ACTIVE_RECOMMENDATIONS / 5);
    expect(explored[0].reason).toMatchObject({ explore: true });
  });

  describe("negative signals", () => {
    const ROCK_PICK = fixtureId("1", 1);
    const JAZZ_PICK = fixtureId("1", 2);
    const DISLIKED = fixtureId("1", 3);

    function scoreOf(albumId: string): number {
      const row = [...fake.recos.values()].find((r) => r.albumId === albumId);
      expect(row).toBeDefined();
      return (row as RecoRow).score;
    }

    function dismiss(albumId: string): void {
      fake.recos.set(`${USER_ID}:${albumId}`, {
        id: `rec-${albumId}`,
        userId: USER_ID,
        albumId,
        score: 0.9,
        reason: null,
        status: RecommendationStatus.DISMISSED,
        generatedAt: new Date(),
      });
    }

    function album(id: string, genreId: string, artistId: string): void {
      fake.albums.push({
        id,
        popularityScore: 0,
        primaryArtistId: artistId,
        genres: [{ genreId, weight: 1 }],
      });
    }

    beforeEach(() => {
      fake.genrePrefs.push(
        { genreId: GENRE_ROCK, weight: 1 },
        { genreId: GENRE_JAZZ, weight: 1 },
      );
      album(ROCK_PICK, GENRE_ROCK, "artist-rock");
      album(JAZZ_PICK, GENRE_JAZZ, "artist-jazz");
    });

    it("lowers a genre after a low rating", async () => {
      album(DISLIKED, GENRE_ROCK, "artist-disliked");
      fake.ratings.push({ albumId: DISLIKED, score: 2 });

      await service.generateForUser(USER_ID);

      expect(scoreOf(ROCK_PICK)).toBeLessThan(scoreOf(JAZZ_PICK));
    });

    it("lowers a genre after a dismissal, but less than after a low rating", async () => {
      album(DISLIKED, GENRE_ROCK, "artist-disliked");
      dismiss(DISLIKED);
      await service.generateForUser(USER_ID);
      const afterDismissal = scoreOf(ROCK_PICK);
      expect(afterDismissal).toBeLessThan(scoreOf(JAZZ_PICK));

      fake.recos.clear();
      fake.ratings.push({ albumId: DISLIKED, score: 2 });
      await service.generateForUser(USER_ID);
      expect(scoreOf(ROCK_PICK)).toBeLessThan(afterDismissal);
    });

    it("does not let vote counts amplify a low rating", async () => {
      album(DISLIKED, GENRE_ROCK, "artist-disliked");
      fake.ratings.push({ albumId: DISLIKED, score: 2 });
      await service.generateForUser(USER_ID);
      const withOneVote = scoreOf(ROCK_PICK);

      const disliked = fake.albums.find((a) => a.id === DISLIKED);
      (disliked as AlbumFixture).genres = [{ genreId: GENRE_ROCK, weight: 12 }];
      await service.generateForUser(USER_ID);

      expect(scoreOf(ROCK_PICK)).toBe(withOneVote);
    });

    it("takes a middling rating as no signal", async () => {
      album(DISLIKED, GENRE_ROCK, "artist-disliked");
      fake.ratings.push({ albumId: DISLIKED, score: 5 });

      await service.generateForUser(USER_ID);

      expect(scoreOf(ROCK_PICK)).toBe(scoreOf(JAZZ_PICK));
    });

    it("never erases a genre the user chose", async () => {
      for (let n = 10; n < 40; n += 1) {
        album(fixtureId("1", n), GENRE_ROCK, `artist-${n}`);
        fake.ratings.push({ albumId: fixtureId("1", n), score: 1 });
      }

      await service.generateForUser(USER_ID);

      expect(scoreOf(ROCK_PICK)).toBeGreaterThan(0);
    });

    it("lowers other albums by a disliked artist", async () => {
      const sameArtist = fixtureId("1", 4);
      album(DISLIKED, GENRE_ROCK, "artist-disliked");
      album(sameArtist, GENRE_ROCK, "artist-disliked");
      fake.ratings.push({ albumId: DISLIKED, score: 2 });

      await service.generateForUser(USER_ID);

      expect(scoreOf(sameArtist)).toBeLessThan(scoreOf(ROCK_PICK));
    });

    it("does not penalize an artist the user favors", async () => {
      const sameArtist = fixtureId("1", 4);
      fake.artistFavorites.push({ artistId: FAV_ARTIST });
      album(DISLIKED, GENRE_ROCK, FAV_ARTIST);
      album(sameArtist, GENRE_ROCK, FAV_ARTIST);
      dismiss(DISLIKED);

      await service.generateForUser(USER_ID);

      expect(scoreOf(sameArtist) - scoreOf(ROCK_PICK)).toBeCloseTo(0.35, 5);
    });
  });

  it("never explores an excluded or off-taste album", async () => {
    fake.genrePrefs.push({ genreId: GENRE_ROCK, weight: 1 });
    seedRockAlbums("d", CANDIDATE_LIMIT);
    const [listened] = seedRockAlbums("e", 1, () => ({ popularityScore: 0 }));
    const [offTaste] = seedRockAlbums("f", 1, () => ({
      popularityScore: 0,
      genres: [{ genreId: GENRE_POP, weight: 1 }],
    }));
    fake.listens.push({ albumId: listened });

    await service.generateForUser(USER_ID);

    const ids = activeAlbumIds(fake);
    expect(ids).not.toContain(listened);
    expect(ids).not.toContain(offTaste);
  });
});

describe("scoreCandidate (pure heuristic)", () => {
  const taste: TasteProfile = {
    genreWeight: new Map([
      [GENRE_ROCK, 1],
      [GENRE_JAZZ, 1],
    ]),
    totalGenreWeight: 2,
    artistAffinity: new Set([FAV_ARTIST]),
    artistAversion: new Map(),
    topGenreIds: [GENRE_ROCK, GENRE_JAZZ],
  };
  const genreNames = new Map([[GENRE_ROCK, "Rock"]]);

  it("weights genre overlap, artist overlap, and popularity per the design formula", () => {
    const scored = scoreCandidate(
      {
        id: ALBUM_MATCH,
        popularityScore: 50,
        primaryArtistId: FAV_ARTIST,
        genres: [{ genreId: GENRE_ROCK, weight: 1 }],
      },
      taste,
      100,
      genreNames,
    );

    // genreOverlap = (1*1)/2 = 0.5 → 0.5*0.5 = 0.25; artistOverlap = 1 → 0.35;
    // popNorm = log1p(50)/log1p(100) → 0.15*~0.852 ≈ 0.128. Total ≈ 0.728.
    expect(scored.score).toBeCloseTo(
      0.25 + 0.35 + 0.15 * (Math.log1p(50) / Math.log1p(100)),
      5,
    );
    expect(scored.reason).toEqual({ topGenre: "Rock", matchedArtist: true });
  });

  it("reads genre weights as relative to the album's strongest genre", () => {
    // MusicBrainz weights are vote counts, not shares.
    const scored = scoreCandidate(
      {
        id: ALBUM_MATCH,
        popularityScore: 0,
        primaryArtistId: OTHER_ARTIST,
        genres: [
          { genreId: GENRE_POP, weight: 10 },
          { genreId: GENRE_ROCK, weight: 5 },
        ],
      },
      taste,
      0,
      genreNames,
    );

    // rock is half as strong as pop here: 0.5 * (1 * 0.5) / 2.
    expect(scored.score).toBeCloseTo(0.125, 5);
  });

  it("scores an off-taste album (no shared genre, no artist) at zero", () => {
    const scored = scoreCandidate(
      {
        id: ALBUM_OTHER_GENRE,
        popularityScore: 0,
        primaryArtistId: OTHER_ARTIST,
        genres: [{ genreId: GENRE_POP, weight: 1 }],
      },
      taste,
      0,
      genreNames,
    );

    expect(scored.score).toBe(0);
    expect(scored.reason).toEqual({ topGenre: null, matchedArtist: false });
  });
});
