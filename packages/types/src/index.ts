import { z } from "zod";

/**
 * Shared domain types and runtime schemas for the Coda monorepo.
 *
 * Fase 0 keeps this intentionally small: it exists to prove the shared-types
 * package builds and is consumable by the apps. Domain models grow in later
 * phases alongside the Prisma schema (`@coda/db`).
 */

/** ISO-8601 timestamp string. */
export type IsoDateTime = string;

/** Branded identifier types keep primitive IDs from being mixed up. */
export type UserId = string & { readonly __brand: "UserId" };
export type AlbumId = string & { readonly __brand: "AlbumId" };

/** Runtime-validated email, reused across API boundaries. */
export const emailSchema = z.string().email();
export type Email = z.infer<typeof emailSchema>;

/** Standard cursor pagination parameters for list endpoints. */
export const paginationParamsSchema = z.object({
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type PaginationParams = z.infer<typeof paginationParamsSchema>;

/** Health payload shape shared between the API and its consumers. */
export const healthStatusSchema = z.object({
  status: z.literal("ok"),
  uptime: z.number().nonnegative(),
});
export type HealthStatus = z.infer<typeof healthStatusSchema>;

/**
 * Onboarding capture rules, shared between `@coda/api` (server-side
 * enforcement) and `@coda/web` (client-side step gating) so the two never
 * drift out of sync.
 */
/** Minimum genres a user MUST select to complete onboarding. */
export const MIN_GENRES = 3;
/** Minimum favorite artists a user MUST select. */
export const MIN_ARTISTS = 1;
/** Maximum favorite artists a user MAY select. */
export const MAX_ARTISTS = 20;
/** Maximum favorite albums a user MAY select (optional). */
export const MAX_ALBUMS = 4;

/**
 * One indexable page in the sitemap feed: the entity id (the web app builds
 * the URL from it) and when it last changed.
 */
export const sitemapEntrySchema = z.object({
  id: z.string().uuid(),
  updatedAt: z.string().datetime(),
});
export type SitemapEntry = z.infer<typeof sitemapEntrySchema>;

/**
 * Payload of the API's public `GET /sitemap`, consumed by the web app's
 * `sitemap.xml`: every album and every PUBLIC list, never a private one.
 */
export const sitemapEntriesSchema = z.object({
  albums: z.array(sitemapEntrySchema),
  lists: z.array(sitemapEntrySchema),
  /** Artists with at least one album, excluding the "Unknown Artist" row. */
  artists: z.array(sitemapEntrySchema),
});
export type SitemapEntries = z.infer<typeof sitemapEntriesSchema>;

/** Why an album was recommended. */
export const recommendationReasonSchema = z.object({
  /** Name of the strongest matched genre, or `null`. */
  topGenre: z.string().nullable(),
  /** Whether the album's primary artist is one the user favors. */
  matchedArtist: z.boolean(),
});
export type RecommendationReason = z.infer<typeof recommendationReasonSchema>;

/** The album a recommendation points at. */
export const recommendationAlbumSchema = z.object({
  id: z.string(),
  title: z.string(),
  coverUrl: z.string().nullable(),
  releaseYear: z.number().int().nullable(),
  primaryArtistId: z.string(),
  primaryArtistName: z.string(),
});
export type RecommendationAlbum = z.infer<typeof recommendationAlbumSchema>;

/** One surfaced recommendation. */
export const recommendationItemSchema = z.object({
  id: z.string(),
  score: z.number(),
  reason: recommendationReasonSchema,
  album: recommendationAlbumSchema,
});
export type RecommendationItem = z.infer<typeof recommendationItemSchema>;

/**
 * Why the recommendation list looks the way it does, so the UI never tells a
 * user to "rate more albums" when the real cause is something else:
 * - `ok`: there are recommendations (`items` is non-empty).
 * - `needs_preferences`: no taste signal yet (not onboarded / not synced).
 * - `no_candidates`: the catalog has nothing matching the user's taste.
 * - `exhausted`: matching albums exist, but the user already listened to,
 *   rated, saved or dismissed all of them.
 * A server or network failure is NOT a status: the request itself fails.
 */
export const recommendationsStatusSchema = z.enum([
  "ok",
  "needs_preferences",
  "no_candidates",
  "exhausted",
]);
export type RecommendationsStatus = z.infer<typeof recommendationsStatusSchema>;

/** `GET /recommendations` response body. */
export const recommendationsResponseSchema = z.object({
  status: recommendationsStatusSchema,
  items: z.array(recommendationItemSchema),
});
export type RecommendationsResponse = z.infer<
  typeof recommendationsResponseSchema
>;

/** An album the viewer has not heard that someone they follow rated highly. */
export const circleItemSchema = z.object({
  album: recommendationAlbumSchema,
  /** How many followed users rated it highly, `recommender` included. */
  recommenderCount: z.number().int().positive(),
  /** The followed user with the highest score, named on the card. */
  recommender: z.object({
    username: z.string(),
    displayName: z.string(),
    score: z.number().int(),
  }),
});
export type CircleItem = z.infer<typeof circleItemSchema>;

/** `GET /recommendations/circle` response body. */
export const circleResponseSchema = z.object({
  items: z.array(circleItemSchema),
});
export type CircleResponse = z.infer<typeof circleResponseSchema>;

/**
 * Discovery analytics events (`POST /events`). Ids only — the API derives the
 * user from the session and the time from its own clock, so a client cannot
 * attribute events to someone else or backdate them.
 */
export const productEventTypeSchema = z.enum([
  "recommendation_impression",
  "recommendation_opened",
  "recommendation_saved",
  "recommendation_dismissed",
  "recommendation_listened",
  "recommendation_rated",
  "listening_queue_removed",
]);
export type ProductEventType = z.infer<typeof productEventTypeSchema>;

export const productEventSchema = z.object({
  type: productEventTypeSchema,
  albumId: z.string().uuid(),
  recommendationId: z.string().uuid().optional(),
});
export type ProductEvent = z.infer<typeof productEventSchema>;

/** Most events one request may carry (one Home render's impressions fit). */
export const MAX_PRODUCT_EVENTS_PER_REQUEST = 50;

export const productEventsRequestSchema = z.object({
  events: z
    .array(productEventSchema)
    .min(1)
    .max(MAX_PRODUCT_EVENTS_PER_REQUEST),
});
export type ProductEventsRequest = z.infer<typeof productEventsRequestSchema>;

/**
 * Artist page contract (`GET /artists/:id`). The public part is identical for
 * every caller; everything derived from the caller lives in `viewer`, which is
 * `null` for anonymous visitors, so a shared response never carries personal
 * data. Every field comes from catalog rows: nothing is synthesized.
 */
export const ARTIST_TOP_RATED_MIN_RATINGS = 3;

export const artistGenreSchema = z.object({
  slug: z.string(),
  name: z.string(),
});
export type ArtistGenre = z.infer<typeof artistGenreSchema>;

export const artistTopRatedAlbumSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  coverUrl: z.string().nullable(),
  releaseYear: z.number().int().nullable(),
  average: z.number(),
  ratingCount: z.number().int(),
});
export type ArtistTopRatedAlbum = z.infer<typeof artistTopRatedAlbumSchema>;

export const artistReviewSchema = z.object({
  id: z.string().uuid(),
  body: z.string(),
  score: z.number().int(),
  createdAt: z.string(),
  likeCount: z.number().int(),
  album: z.object({
    id: z.string().uuid(),
    title: z.string(),
    coverUrl: z.string().nullable(),
  }),
  author: z.object({
    username: z.string(),
    displayName: z.string(),
    avatarUrl: z.string().nullable(),
  }),
});
export type ArtistReview = z.infer<typeof artistReviewSchema>;

export const artistViewerSchema = z.object({
  /** Albums listened to or rated (the Sprint 1 "resolved" predicate). */
  listenedCount: z.number().int(),
  ratedCount: z.number().int(),
  /** Mean of the viewer's ratings for this artist, `null` when unrated. */
  averageScore: z.number().nullable(),
  /** Saved to Want to Listen and not resolved yet. */
  savedCount: z.number().int(),
  favoriteAlbum: z
    .object({
      id: z.string().uuid(),
      title: z.string(),
      score: z.number().int(),
    })
    .nullable(),
  /** Reviews by people the viewer follows, newest first. */
  followingReviews: z.array(artistReviewSchema),
});
export type ArtistViewer = z.infer<typeof artistViewerSchema>;

export const artistDetailSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  genres: z.array(artistGenreSchema),
  albumCount: z.number().int(),
  /** Up to four album covers, for the header when there is no image. */
  coverMosaic: z.array(z.string()),
  topRated: z.array(artistTopRatedAlbumSchema),
  featuredReviews: z.array(artistReviewSchema),
  viewer: artistViewerSchema.nullable(),
});
export type ArtistDetail = z.infer<typeof artistDetailSchema>;

/** Discography query (`GET /artists/:id/albums`). Personal filters need a session. */
export const artistAlbumSortSchema = z.enum([
  "newest",
  "oldest",
  "top_rated",
  "popularity",
]);
export type ArtistAlbumSort = z.infer<typeof artistAlbumSortSchema>;

export const artistAlbumFilterSchema = z.enum([
  "all",
  "listened",
  "unheard",
  "saved",
]);
export type ArtistAlbumFilter = z.infer<typeof artistAlbumFilterSchema>;

export const ARTIST_ALBUMS_PAGE_SIZE = 24;

export const artistAlbumsQuerySchema = z.object({
  sort: artistAlbumSortSchema.default("newest"),
  filter: artistAlbumFilterSchema.default("all"),
  /** Opaque cursor returned as `nextCursor` by the previous page. */
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(60)
    .default(ARTIST_ALBUMS_PAGE_SIZE),
});
export type ArtistAlbumsQuery = z.infer<typeof artistAlbumsQuerySchema>;

export const artistAlbumSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  coverUrl: z.string().nullable(),
  releaseYear: z.number().int().nullable(),
  average: z.number().nullable(),
  ratingCount: z.number().int(),
  /** `null` for anonymous callers. */
  viewer: z
    .object({
      /** Listened or rated. */
      resolved: z.boolean(),
      score: z.number().int().nullable(),
      wantToListenId: z.string().uuid().nullable(),
    })
    .nullable(),
});
export type ArtistAlbum = z.infer<typeof artistAlbumSchema>;

export const artistAlbumsPageSchema = z.object({
  items: z.array(artistAlbumSchema),
  /** Albums matching the filter, across all pages. */
  total: z.number().int(),
  nextCursor: z.string().nullable(),
  /** `false` when no album has popularity data: hide the popularity sort. */
  popularityAvailable: z.boolean(),
});
export type ArtistAlbumsPage = z.infer<typeof artistAlbumsPageSchema>;
