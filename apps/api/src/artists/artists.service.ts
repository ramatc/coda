import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  ARTIST_TOP_RATED_MIN_RATINGS,
  artistAlbumsQuerySchema,
  type ArtistAlbum,
  type ArtistAlbumSort,
  type ArtistAlbumsPage,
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

/** The viewer's state over a set of albums (see `loadViewerState`). */
interface ViewerState {
  /** Listened OR rated: the Sprint 1 "resolved" predicate. */
  resolved: Set<string>;
  scores: Map<string, number>;
  /** Album id → raw `WantToListen` row id. */
  wants: Map<string, string>;
}

/**
 * Read side of the artist page (`GET /artists/:id` and its discography). The
 * public part is the same for every caller; per-caller data is resolved only
 * into `viewer` blocks, so a response never mixes another user's state in.
 * The query count is constant in the size of the discography: albums are
 * loaded once and every aggregate is batched over their ids.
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
    const artist = await this.findArtist(rawId);
    const db = this.prisma.client;

    const albums = await db.album.findMany({
      where: { primaryArtistId: artist.id },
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
   * One page of the artist's discography, sorted and filtered. Discographies
   * are bounded (hundreds of albums at most), so the album keys are loaded
   * once, aggregates are batched over their ids, and sorting, filtering and
   * slicing happen in memory: the query count is constant and the cursor is a
   * stable offset into the sorted list. Personal filters need a session.
   */
  async listAlbums(
    clerkUserId: string | undefined,
    rawId: unknown,
    rawQuery: unknown,
  ): Promise<ArtistAlbumsPage> {
    const parsed = artistAlbumsQuerySchema.safeParse(rawQuery ?? {});
    if (!parsed.success) {
      throw new BadRequestException("Invalid discography query.");
    }
    const { sort, filter, cursor, limit } = parsed.data;
    if (filter !== "all" && !clerkUserId) {
      throw new UnauthorizedException("Sign in to filter by your activity.");
    }

    const artist = await this.findArtist(rawId);
    const db = this.prisma.client;
    const albums = await db.album.findMany({
      where: { primaryArtistId: artist.id },
      select: {
        id: true,
        title: true,
        coverUrl: true,
        releaseDate: true,
        popularityScore: true,
      },
    });
    const ids = albums.map((a) => a.id);

    const user =
      clerkUserId && ids.length
        ? await db.user.findUnique({
            where: { clerkUserId },
            select: { id: true },
          })
        : null;
    const [groups, state] = ids.length
      ? await Promise.all([
          db.rating.groupBy({
            by: ["albumId"],
            where: { albumId: { in: ids } },
            _avg: { score: true },
            _count: { _all: true },
          }),
          user ? this.loadViewerState(user.id, ids) : Promise.resolve(null),
        ])
      : [[], null];

    const aggregate = new Map(
      groups.map((g) => [
        g.albumId,
        { average: g._avg.score ?? null, count: g._count._all },
      ]),
    );
    const signedIn = clerkUserId !== undefined;
    const rows: SortRow[] = albums.map((album) => {
      const agg = aggregate.get(album.id);
      return {
        album,
        item: {
          id: album.id,
          title: album.title,
          coverUrl: album.coverUrl,
          releaseYear: album.releaseDate?.getUTCFullYear() ?? null,
          average: agg?.average ?? null,
          ratingCount: agg?.count ?? 0,
          viewer: signedIn
            ? {
                resolved: state?.resolved.has(album.id) ?? false,
                score: state?.scores.get(album.id) ?? null,
                wantToListenId: state?.wants.get(album.id) ?? null,
              }
            : null,
        },
      };
    });

    const matching = rows.filter(({ item }) => {
      const v = item.viewer;
      switch (filter) {
        case "listened":
          return v?.resolved === true;
        case "unheard":
          return v !== null && !v.resolved;
        case "saved":
          return v !== null && !v.resolved && v.wantToListenId !== null;
        default:
          return true;
      }
    });
    matching.sort((a, b) => compareAlbums(sort, a, b));

    const offset = cursor ? Number(cursor) : 0;
    const next = offset + limit;
    return {
      items: matching.slice(offset, next).map(({ item }) => item),
      total: matching.length,
      nextCursor: next < matching.length ? String(next) : null,
      popularityAvailable: albums.some((a) => a.popularityScore > 0),
    };
  }

  /** Validates the id and loads the artist; the shared placeholder is a 404. */
  private async findArtist(rawId: unknown) {
    const id = validateId(rawId);
    const artist = await this.prisma.client.artist.findUnique({
      where: { id },
      select: { id: true, name: true, imageUrl: true, spotifyId: true },
    });
    // The shared placeholder that holds artist-less albums is not a real artist.
    if (!artist || artist.spotifyId === UNKNOWN_ARTIST_SPOTIFY_ID) {
      throw new NotFoundException(`Unknown artist: ${id}`);
    }
    return artist;
  }

  /**
   * The caller's relationship with the artist. `null` for anonymous callers
   * and for a Clerk id without a local `User` row yet (eventual webhook sync).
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

    if (albums.length === 0) {
      return {
        listenedCount: 0,
        ratedCount: 0,
        averageScore: null,
        savedCount: 0,
        favoriteAlbum: null,
        followingReviews: [],
      };
    }

    const ids = albums.map((a) => a.id);
    const [state, following] = await Promise.all([
      this.loadViewerState(user.id, ids),
      db.review.findMany({
        where: {
          albumId: { in: ids },
          isSpoiler: false,
          user: { followers: { some: { followerId: user.id } } },
        },
        orderBy: { createdAt: "desc" },
        take: MAX_REVIEWS,
        select: REVIEW_SELECT,
      }) as Promise<ReviewRow[]>,
    ]);

    const scores = [...state.scores];
    let best: { albumId: string; score: number } | null = null;
    for (const [albumId, score] of scores) {
      if (best === null || score > best.score) best = { albumId, score };
    }
    const titleById = new Map(albums.map((a) => [a.id, a.title]));

    return {
      listenedCount: state.resolved.size,
      ratedCount: scores.length,
      averageScore: scores.length
        ? scores.reduce((sum, [, score]) => sum + score, 0) / scores.length
        : null,
      savedCount: [...state.wants.keys()].filter(
        (albumId) => !state.resolved.has(albumId),
      ).length,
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

  /** The viewer's state over a set of albums, in three batched queries. */
  private async loadViewerState(
    userId: string,
    albumIds: string[],
  ): Promise<ViewerState> {
    const where = { userId, albumId: { in: albumIds } };
    const db = this.prisma.client;
    const [listens, ratings, wants] = await Promise.all([
      db.listen.findMany({
        where,
        select: { albumId: true },
        distinct: ["albumId"],
      }),
      db.rating.findMany({ where, select: { albumId: true, score: true } }),
      db.wantToListen.findMany({ where, select: { id: true, albumId: true } }),
    ]);
    return {
      resolved: new Set([
        ...listens.map((l) => l.albumId),
        ...ratings.map((r) => r.albumId),
      ]),
      scores: new Map(ratings.map((r) => [r.albumId, r.score])),
      wants: new Map(wants.map((w) => [w.albumId, w.id])),
    };
  }
}

interface SortRow {
  item: ArtistAlbum;
  album: { title: string; releaseDate: Date | null; popularityScore: number };
}

/** Sort order with deterministic tie-breaks; missing values always go last. */
function compareAlbums(sort: ArtistAlbumSort, a: SortRow, b: SortRow): number {
  const time = (r: SortRow) => r.album.releaseDate?.getTime() ?? null;
  const nullsLast = (x: number | null, y: number | null, dir: 1 | -1) =>
    x === null ? (y === null ? 0 : 1) : y === null ? -1 : (x - y) * dir;
  const byTitle =
    a.album.title.localeCompare(b.album.title) ||
    a.item.id.localeCompare(b.item.id);
  switch (sort) {
    case "oldest":
      return nullsLast(time(a), time(b), 1) || byTitle;
    case "top_rated":
      return (
        nullsLast(a.item.average, b.item.average, -1) ||
        b.item.ratingCount - a.item.ratingCount ||
        nullsLast(time(a), time(b), -1) ||
        byTitle
      );
    case "popularity":
      return (
        b.album.popularityScore - a.album.popularityScore ||
        nullsLast(time(a), time(b), -1) ||
        byTitle
      );
    default:
      return nullsLast(time(a), time(b), -1) || byTitle;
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
