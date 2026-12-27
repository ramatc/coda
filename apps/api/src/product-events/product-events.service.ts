import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, ProductEventType as DbProductEventType } from "@coda/db";
import { productEventsRequestSchema, type ProductEventType } from "@coda/types";
import { PrismaService } from "../prisma/prisma.service.js";

/** Wire name (`@coda/types`) -> persisted enum value. */
const DB_TYPE: Record<ProductEventType, DbProductEventType> = {
  recommendation_impression: DbProductEventType.RECOMMENDATION_IMPRESSION,
  recommendation_opened: DbProductEventType.RECOMMENDATION_OPENED,
  recommendation_saved: DbProductEventType.RECOMMENDATION_SAVED,
  recommendation_dismissed: DbProductEventType.RECOMMENDATION_DISMISSED,
  recommendation_listened: DbProductEventType.RECOMMENDATION_LISTENED,
  recommendation_rated: DbProductEventType.RECOMMENDATION_RATED,
  listening_queue_removed: DbProductEventType.LISTENING_QUEUE_REMOVED,
};

/** Default attribution window for the primary metric. */
export const CONVERSION_WINDOW_DAYS = 14;

/** Result of {@link ProductEventsService.recommendationListenConversion}. */
export interface ListenConversion {
  /** Distinct (user, album) pairs first shown as a recommendation in range. */
  recommended: number;
  /** Of those, how many got a listen by the same user within the window. */
  listened: number;
  /** `listened / recommended`, or `null` when nothing was recommended. */
  rate: number | null;
}

/** Midnight UTC of `date`: the dedup bucket of the unique index. */
function utcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

/**
 * Discovery analytics (Sprint 1, 1.6). Stores ids-only events and answers the
 * primary question: what share of recommendations turned into a logged listen
 * within 14 days. No external vendor; the data stays in Postgres and is
 * deleted with the user.
 */
@Injectable()
export class ProductEventsService {
  constructor(
    private readonly prisma: PrismaService,
    /** Injectable clock, so tests can pin "now" and the UTC day. */
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Records a batch for the caller. User and time come from the server, never
   * the body. Duplicates of (user, type, album, day) are skipped, so a Home
   * re-render or a retried request never inflates the counts.
   */
  async record(
    clerkUserId: string,
    body: unknown,
  ): Promise<{ recorded: number }> {
    const parsed = productEventsRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException("Invalid events payload.");
    }

    const user = await this.prisma.client.user.findUnique({
      where: { clerkUserId },
      select: { id: true },
    });
    if (!user) {
      throw new NotFoundException({
        message: "No user found for the current session",
        code: "ACCOUNT_NOT_SYNCED",
      });
    }

    const occurredAt = this.now();
    const day = utcDay(occurredAt);
    const { count } = await this.prisma.client.productEvent.createMany({
      data: parsed.data.events.map((event) => ({
        userId: user.id,
        type: DB_TYPE[event.type],
        albumId: event.albumId,
        recommendationId: event.recommendationId ?? null,
        occurredAt,
        day,
      })),
      skipDuplicates: true,
    });
    return { recorded: count };
  }

  /**
   * The primary metric. A pair counts as recommended when its FIRST-ever
   * impression falls in `[from, to)` (so an album re-shown for weeks counts
   * once), and as converted when the same user logged a listen of that album
   * at or after that first impression and within `windowDays`. Listens before
   * the impression are never credited (no future information leaks into the
   * past). Choose `to` at least `windowDays` before now, or the newest pairs
   * have not had their full window yet.
   */
  async recommendationListenConversion(
    from: Date,
    to: Date,
    windowDays: number = CONVERSION_WINDOW_DAYS,
  ): Promise<ListenConversion> {
    const [row] = await this.prisma.client.$queryRaw<
      { recommended: number; listened: number }[]
    >(Prisma.sql`
      WITH first_impression AS (
        SELECT user_id, album_id, MIN(occurred_at) AS shown_at
        FROM product_events
        WHERE type = 'RECOMMENDATION_IMPRESSION'
        GROUP BY user_id, album_id
      )
      SELECT
        COUNT(*)::int AS recommended,
        COUNT(*) FILTER (
          WHERE EXISTS (
            SELECT 1 FROM listens l
            WHERE l.user_id = f.user_id
              AND l.album_id = f.album_id
              AND l.listened_at >= f.shown_at
              AND l.listened_at < f.shown_at + make_interval(days => ${windowDays}::int)
          )
        )::int AS listened
      FROM first_impression f
      WHERE f.shown_at >= ${from} AND f.shown_at < ${to}
    `);
    const recommended = row?.recommended ?? 0;
    const listened = row?.listened ?? 0;
    return {
      recommended,
      listened,
      rate: recommended === 0 ? null : listened / recommended,
    };
  }
}
