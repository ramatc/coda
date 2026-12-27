import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  ARTIST_TOP_RATED_MIN_RATINGS,
  type ArtistDetail,
  type ArtistGenre,
  type ArtistReview,
  type ArtistTopRatedAlbum,
  type ArtistViewer,
} from "@coda/types";
import { PrismaService } from "../prisma/prisma.service.js";
import { UUID_PATTERN } from "../tracking/tracking.constants.js";
import { UNKNOWN_ARTIST_SPOTIFY_ID } from "../catalog-import/spotify.client.js";

const MAX_GENRES = 3;
const MOSAIC_SIZE = 4;
const MAX_TOP_RATED = 5;
const MAX_REVIEWS = 3;

const REVIEW_SELECT = {
  id: true,
  body: true,
  createdAt: true,
  rating: { select: { score: true } },
  album: { select: { id: true, title: true, coverUrl: true } },
  user: {
    select: {
      profile: {
        select: { username: true, displayName: true, avatarUrl: true },
      },
    },
  },
  _count: { select: { likes: true } },
} as const;

interface ReviewRow {
  id: string;
  body: string;
  createdAt: Date;
  rating: { score: number };
  album: { id: string; title: string; coverUrl: string | null };
  user: {
    profile: {
      username: string;
      displayName: string;
      avatarUrl: string | null;
    } | null;
  };
  _count: { likes: number };
}

/**
 * Read side of the artist page (`GET /artists/:id`). The public part is the
 * same for every caller; per-caller data is resolved only into `viewer`, so
 * the response never mixes another user's state in. The query count is
 * constant in the size of the discography: albums are loaded once and every
 * aggregate is batched over their ids.
 *
 * The discography is the artist's `primaryArtist` albums: ingestion never
 * writes `AlbumArtist`, so featured credits are not reliable yet.
 */
@Injectable()
export class ArtistsService {
  constructor(private readonly prisma: PrismaService) {}

  async getArtist(
    clerkUserId: string | undefined,
    rawId: unknown,
  ): Promise<ArtistDetail> {
    const id = validateId(rawId);
    const db = this.prisma.client;

    const artist = await db.artist.findUnique({
      where: { id },
      select: { id: true, name: true, imageUrl: true, spotifyId: true },
    });
    // The shared placeholder that holds artist-less albums is not a real artist.
    if (!artist || artist.spotifyId === UNKNOWN_ARTIST_SPOTIFY_ID) {
      throw new NotFoundException(`Unknown artist: ${id}`);
    }

    const albums = await db.album.findMany({
      where: { primaryArtistId: id },
      select: {
        id: true,
        title: true,
        coverUrl: true,
        releaseDate: true,
        genres: {
          select: {
            weight: true,
            genre: { select: { slug: true, name: true } },
          },
        },
      },
      orderBy: [{ popularityScore: "desc" }, { releaseDate: "desc" }],
    });
    const albumIds = albums.map((a) => a.id);

    const [ratingGroups, featured, viewer] = albumIds.length
      ? await Promise.all([
          db.rating.groupBy({
            by: ["albumId"],
            where: { albumId: { in: albumIds } },
            _avg: { score: true },
            _count: { _all: true },
          }),
          db.review.findMany({
            where: { albumId: { in: albumIds }, isSpoiler: false },
            orderBy: [{ likes: { _count: "desc" } }, { createdAt: "desc" }],
            take: MAX_REVIEWS,
            select: REVIEW_SELECT,
          }) as Promise<ReviewRow[]>,
          this.resolveViewer(clerkUserId, albums),
        ])
      : [[], [], await this.resolveViewer(clerkUserId, albums)];

    const albumById = new Map(albums.map((a) => [a.id, a]));
    const topRated: ArtistTopRatedAlbum[] = ratingGroups
      .filter((g) => g._count._all >= ARTIST_TOP_RATED_MIN_RATINGS)
      .map((g) => ({ group: g, album: albumById.get(g.albumId)! }))
      .sort(
        (a, b) =>
          (b.group._avg.score ?? 0) - (a.group._avg.score ?? 0) ||
          b.group._count._all - a.group._count._all,
      )
      .slice(0, MAX_TOP_RATED)
      .map(({ group, album }) => ({
        id: album.id,
        title: album.title,
        coverUrl: album.coverUrl,
        releaseYear: album.releaseDate?.getUTCFullYear() ?? null,
        average: group._avg.score ?? 0,
        ratingCount: group._count._all,
      }));

    return {
      id: artist.id,
      name: artist.name,
      imageUrl: artist.imageUrl,
      genres: aggregateGenres(albums),
      albumCount: albums.length,
      coverMosaic: albums
        .map((a) => a.coverUrl)
        .filter((url): url is string => url !== null)
        .slice(0, MOSAIC_SIZE),
      topRated,
      featuredReviews: featured.map(toReview),
      viewer,
    };
  }

  /**
   * The caller's relationship with the artist. `null` for anonymous callers
   * and for a Clerk id without a local `User` row yet (eventual webhook sync).
   * "Listened" is the Sprint 1 resolved predicate: listened OR rated.
   */
  private async resolveViewer(
    clerkUserId: string | undefined,
    albums: { id: string; title: string }[],
  ): Promise<ArtistViewer | null> {
    if (!clerkUserId) return null;
    const db = this.prisma.client;
    const user = await db.user.findUnique({
      where: { clerkUserId },
      select: { id: true },
    });
    if (!user) return null;

    const empty: ArtistViewer = {
      listenedCount: 0,
      ratedCount: 0,
      averageScore: null,
      savedCount: 0,
      favoriteAlbum: null,
      followingReviews: [],
    };
    if (albums.length === 0) return empty;

    const scope = { userId: user.id, albumId: { in: albums.map((a) => a.id) } };
    const [listens, ratings, wants, following] = await Promise.all([
      db.listen.findMany({
        where: scope,
        select: { albumId: true },
        distinct: ["albumId"],
      }),
      db.rating.findMany({
        where: scope,
        select: { albumId: true, score: true },
      }),
      db.wantToListen.findMany({ where: scope, select: { albumId: true } }),
      db.review.findMany({
        where: {
          albumId: scope.albumId,
          isSpoiler: false,
          user: { followers: { some: { followerId: user.id } } },
        },
        orderBy: { createdAt: "desc" },
        take: MAX_REVIEWS,
        select: REVIEW_SELECT,
      }) as Promise<ReviewRow[]>,
    ]);

    const resolved = new Set([
      ...listens.map((l) => l.albumId),
      ...ratings.map((r) => r.albumId),
    ]);
    const best = ratings.reduce<{ albumId: string; score: number } | null>(
      (top, r) => (top === null || r.score > top.score ? r : top),
      null,
    );
    const titleById = new Map(albums.map((a) => [a.id, a.title]));

    return {
      listenedCount: resolved.size,
      ratedCount: ratings.length,
      averageScore: ratings.length
        ? ratings.reduce((s, r) => s + r.score, 0) / ratings.length
        : null,
      savedCount: wants.filter((w) => !resolved.has(w.albumId)).length,
      favoriteAlbum: best
        ? {
            id: best.albumId,
            title: titleById.get(best.albumId)!,
            score: best.score,
          }
        : null,
      followingReviews: following.map(toReview),
    };
  }
}

function aggregateGenres(
  albums: { genres: { weight: number; genre: ArtistGenre }[] }[],
): ArtistGenre[] {
  const totals = new Map<string, { genre: ArtistGenre; weight: number }>();
  for (const album of albums) {
    for (const { weight, genre } of album.genres) {
      const entry = totals.get(genre.slug);
      if (entry) entry.weight += weight;
      else totals.set(genre.slug, { genre, weight });
    }
  }
  return [...totals.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_GENRES)
    .map(({ genre }) => ({ slug: genre.slug, name: genre.name }));
}

function toReview(row: ReviewRow): ArtistReview {
  return {
    id: row.id,
    body: row.body,
    score: row.rating.score,
    createdAt: row.createdAt.toISOString(),
    likeCount: row._count.likes,
    album: row.album,
    author: {
      username: row.user.profile?.username ?? "",
      displayName: row.user.profile?.displayName ?? "",
      avatarUrl: row.user.profile?.avatarUrl ?? null,
    },
  };
}

function validateId(value: unknown): string {
  if (typeof value === "string" && UUID_PATTERN.test(value.trim())) {
    return value.trim();
  }
  throw new BadRequestException("artistId must be a valid id.");
}
