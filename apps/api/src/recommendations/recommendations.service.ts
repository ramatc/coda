import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { RecommendationStatus } from "@coda/db";
import type {
  RecommendationItem,
  RecommendationReason,
  RecommendationsResponse,
  RecommendationsStatus,
} from "@coda/types";
import { PrismaService } from "../prisma/prisma.service.js";
import { arrangeRecommendations } from "./arrange-recommendations.js";
import {
  RecoGenerationService,
  type RecoGenerationOutcome,
} from "./reco-generation.service.js";
import { RecoQueue } from "./reco.queue.js";
import { UUID_PATTERN } from "./recommendations.constants.js";

export type {
  RecommendationAlbum,
  RecommendationItem,
  RecommendationReason,
  RecommendationsResponse,
} from "@coda/types";

interface RecommendationRow {
  id: string;
  score: number;
  reason: unknown;
  album: {
    id: string;
    title: string;
    coverUrl: string | null;
    releaseDate: Date | null;
    primaryArtist: { id: string; name: string };
  };
}

/**
 * Recommendations read + dismiss surface (PR11), backing `GET /recommendations`
 * and `POST /recommendations/:id/dismiss`. Runs behind the global `ClerkGuard`;
 * the controller passes the verified Clerk user id.
 *
 * Reads the `ACTIVE` `Recommendation` rows the generation worker precomputes
 * (design Decision #7 — fast home render off a precomputed projection). As with
 * the album-detail and activity reads (PR9/PR10), the caller's LOCAL `User` row
 * may not be synced yet — the read degrades to an empty list rather than a 404
 * (an unsynced account has no recommendations anyway). The dismiss WRITE path,
 * by contrast, 404s an unsynced user, mirroring the tracking write paths.
 *
 * Cold-read fallback: if a synced, onboarded user has no `ACTIVE` recommendations
 * yet (the async generation worker has not run — e.g. it is not deployed in this
 * environment, or the onboarding-trigger job is still queued), generation runs
 * SYNCHRONOUSLY on the read so `/home` is never empty for a user who has
 * completed onboarding (spec: "WHEN they view /home THEN recommendations are
 * generated"). The precompute path keeps steady-state reads fast; this fallback
 * only pays the generation cost on the first cold read.
 *
 * Known Fase 1 MVP gap (documented, not fixed): like the catalog-import and
 * search-sync workers before it, the standalone `reco-worker.ts` process (which
 * owns both the `reco-generation` queue consumer and the nightly full-refresh
 * cron) is NOT wired into `docker-compose.yml` or CI. In practice this means the
 * synchronous cold-read fallback below is likely the PRIMARY code path that
 * generates recommendations in dev and most deployments today, not merely a rare
 * rescue path for a not-yet-processed queue job — worth knowing before assuming
 * the precompute path is doing the steady-state work it was designed for.
 */
@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly generation: RecoGenerationService,
    private readonly recoQueue: RecoQueue,
  ) {}

  /**
   * The caller's active recommendations, strongest score first but varied (see
   * {@link arrangeRecommendations}), with a
   * `status` explaining an empty list (see `recommendationsStatusSchema`).
   * When empty for a synced user, a synchronous generation is attempted once
   * (cold-read fallback) before returning.
   */
  async getRecommendations(
    clerkUserId: string,
  ): Promise<RecommendationsResponse> {
    const userId = await this.resolveUserId(clerkUserId);
    if (userId === null) {
      return { status: "needs_preferences", items: [] };
    }

    const rows = await this.readActive(userId);
    if (rows.length > 0) {
      return { status: "ok", items: rows.map((row) => this.toItem(row)) };
    }

    // Cold read: no visible recommendations. Generate on the spot so a
    // freshly-onboarded user (or one who just went through the whole list)
    // still sees results, and keep the run's outcome to explain an empty one.
    const { outcome } = await this.generation.generateForUser(userId);
    const fresh = await this.readActive(userId);
    if (fresh.length > 0) {
      return { status: "ok", items: fresh.map((row) => this.toItem(row)) };
    }
    return { status: emptyStatus(outcome), items: [] };
  }

  /**
   * Dismisses one of the caller's recommendations: flips it to `DISMISSED` and
   * stamps `dismissedAt`, so future generation runs exclude its album (spec:
   * "Dismissed recommendation does not reappear"). Scoped to the caller's own
   * rows — a caller can never dismiss another user's recommendation. A 404 is
   * returned when the id is unknown or not the caller's (indistinguishable on
   * purpose, so it does not leak the existence of another user's row).
   *
   * A dismissal is also a taste signal, so it enqueues the debounced
   * regeneration. That is best-effort and deliberately not awaited: while Redis
   * is down an enqueue can stall for a long time instead of failing.
   */
  async dismiss(
    clerkUserId: string,
    recommendationId: unknown,
  ): Promise<{ id: string; status: RecommendationStatus }> {
    const userId = await this.requireUserId(clerkUserId);
    const id = this.validateId(recommendationId);

    // Scope the flip to the caller's own row. `updateMany` returns a count
    // (never throws on a no-match), so a 0-count cleanly maps to a 404 without a
    // pre-check race — and re-dismissing an already-dismissed row is idempotent.
    const result = await this.prisma.client.recommendation.updateMany({
      where: { id, userId },
      data: {
        status: RecommendationStatus.DISMISSED,
        dismissedAt: new Date(),
      },
    });
    if (result.count === 0) {
      throw new NotFoundException("Recommendation not found");
    }
    void this.recoQueue
      .enqueueDebouncedGeneration(userId)
      .catch((err: unknown) => {
        this.logger.warn(
          `Could not enqueue recommendation regeneration for user ${userId}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      });
    return { id, status: RecommendationStatus.DISMISSED };
  }

  /**
   * Reads the caller's `ACTIVE` recommendations in display order.
   *
   * Read-time exclusion: an album the caller listened to, rated, saved to
   * want-to-listen or favorited AFTER the last generation run is filtered out
   * here (`NOT EXISTS` per relation), so it disappears the moment that write
   * commits instead of waiting for the debounced regeneration. This also makes
   * the read immune to an in-flight generation job that computed its top set
   * before the write landed.
   */
  private async readActive(userId: string): Promise<RecommendationRow[]> {
    const byCaller = { none: { userId } };
    const rows = (await this.prisma.client.recommendation.findMany({
      where: {
        userId,
        status: RecommendationStatus.ACTIVE,
        album: {
          listens: byCaller,
          ratings: byCaller,
          wantToListen: byCaller,
          userFavorites: byCaller,
        },
      },
      orderBy: [{ score: "desc" }, { generatedAt: "desc" }],
      select: {
        id: true,
        score: true,
        reason: true,
        album: {
          select: {
            id: true,
            title: true,
            coverUrl: true,
            releaseDate: true,
            primaryArtist: { select: { id: true, name: true } },
          },
        },
      },
    })) as RecommendationRow[];
    return arrangeRecommendations(rows, (row) => ({
      artistId: row.album.primaryArtist.id,
      explore: isExploration(row.reason),
    }));
  }

  private toItem(row: RecommendationRow): RecommendationItem {
    return {
      id: row.id,
      score: row.score,
      reason: normalizeReason(row.reason),
      album: {
        id: row.album.id,
        title: row.album.title,
        coverUrl: row.album.coverUrl,
        releaseYear: row.album.releaseDate
          ? row.album.releaseDate.getUTCFullYear()
          : null,
        primaryArtistId: row.album.primaryArtist.id,
        primaryArtistName: row.album.primaryArtist.name,
      },
    };
  }

  /**
   * Resolves the local `User.id`, or `null` when unsynced (read paths degrade to
   * an empty list — the same read/write asymmetry as PR9/PR10).
   */
  private async resolveUserId(clerkUserId: string): Promise<string | null> {
    const user = await this.prisma.client.user.findUnique({
      where: { clerkUserId },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  /** Resolves the local `User.id`, or throws 404 (write paths, e.g. dismiss). */
  private async requireUserId(clerkUserId: string): Promise<string> {
    const userId = await this.resolveUserId(clerkUserId);
    if (userId === null) {
      throw new NotFoundException({
        message: "No user found for the current session",
        code: "ACCOUNT_NOT_SYNCED",
      });
    }
    return userId;
  }

  /** Validates a UUID-shaped id before it reaches Postgres (clean 400). */
  private validateId(value: unknown): string {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (UUID_PATTERN.test(trimmed)) {
        return trimmed;
      }
    }
    throw new BadRequestException("id must be a valid id.");
  }
}

/**
 * Maps an empty generation run to the status the UI explains. `generated` but
 * still empty means the caller engaged with every fresh row between generation
 * and read (read-time exclusion hid them all), which IS exhaustion.
 */
function emptyStatus(outcome: RecoGenerationOutcome): RecommendationsStatus {
  switch (outcome) {
    case "no_taste":
      return "needs_preferences";
    case "no_candidates":
      return "no_candidates";
    case "exhausted":
    case "generated":
      return "exhausted";
  }
}

/** Whether a persisted `reason` marks a pick from the exploration sample. */
function isExploration(reason: unknown): boolean {
  return (
    typeof reason === "object" &&
    reason !== null &&
    (reason as Record<string, unknown>).explore === true
  );
}

/** Coerces a persisted `reason` JSON blob into the typed shape, tolerating null. */
function normalizeReason(reason: unknown): RecommendationReason {
  if (reason && typeof reason === "object") {
    const record = reason as Record<string, unknown>;
    return {
      topGenre: typeof record.topGenre === "string" ? record.topGenre : null,
      matchedArtist: record.matchedArtist === true,
    };
  }
  return { topGenre: null, matchedArtist: false };
}
