import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, Logger, NotFoundException } from "@nestjs/common";
import { ActivityType, NotificationType, Prisma } from "@coda/db";
import { NotificationsService } from "../src/notifications/notifications.service.js";
import { SocialService } from "../src/social/social.service.js";
import type { PrismaService } from "../src/prisma/prisma.service.js";

const CALLER_CLERK = "clerk_caller";
const CALLER_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_CLERK = "clerk_target";
const TARGET_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_USERNAME = "target";
const THIRD_ID = "33333333-3333-4333-8333-333333333333";
const FOURTH_ID = "44444444-4444-4444-8444-444444444444";
const REVIEW_ID = "77777777-7777-4777-8777-777777777777";

interface FollowRow {
  followerId: string;
  followingId: string;
}

/**
 * A notification row, trimmed to what the follow hook actually exercises.
 * `NotificationsService.notifyFollow` only ever INSERTS, so there is no read
 * projection to model here — but the `(recipient, actor, type)` triple and
 * `readAt` must be addressable, because that is precisely what the Decision 17
 * partial unique index keys on.
 */
interface NotificationRow {
  id: string;
  recipientUserId: string;
  actorUserId: string;
  type: NotificationType;
  readAt: Date | null;
}

/** An activity-event row in the shape {@link SocialService.getFeed} selects it. */
interface FeedEventRow {
  id: string;
  userId: string;
  type: ActivityType;
  occurredAt: Date;
  payload: unknown;
  album: {
    id: string;
    title: string;
    coverUrl: string | null;
    primaryArtist: { id: string; name: string };
  };
  /**
   * The nested `review` select, widened by slice 3 to carry the review's own id
   * plus its `_count` aggregation of likes and comments — the same shape the
   * personal stream selects (`activity.service.spec.ts`), so the two card
   * surfaces cannot drift. The relation stays nullable (`SetNull`), which is
   * what degrades all three projected fields to `null` for a stranded event.
   */
  review: {
    id: string;
    body: string;
    _count: { likes: number; comments: number };
  } | null;
}

interface ActorProfile {
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

const ALBUM = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  title: "OK Computer",
  coverUrl: "https://cdn.coda.test/ok.jpg",
  primaryArtist: { id: "artist-1", name: "Radiohead" },
};

/**
 * In-memory Prisma stand-in honouring the exact queries {@link SocialService}
 * issues for the follow graph: `user.findUnique` by clerk id, `profile.findUnique`
 * by username, and `follow.create` / `follow.deleteMany` / `follow.count`. Proves
 * the follow/unfollow/stats logic deterministically without a live Postgres
 * (the project's no-docker sandbox convention, mirroring activity.service.spec).
 */
function createFakePrisma() {
  // clerkUserId -> local user id
  const usersByClerk = new Map<string, string>();
  // username (lowercased) -> local user id
  const usersByUsername = new Map<string, string>();
  const follows: FollowRow[] = [];
  // Fan-in feed source: activity events keyed by their owning user id, plus the
  // actor profile the feed nests per event.
  const activityEvents: FeedEventRow[] = [];
  const profilesByUserId = new Map<string, ActorProfile>();
  // Rows minted by the follow → notification hook, via the REAL
  // NotificationsService running over this same fake.
  const notifications: NotificationRow[] = [];
  /** Set by a test to make the NEXT notification insert fail for a non-dedup reason. */
  const control: { nextNotificationError: unknown } = {
    nextNotificationError: null,
  };
  let notificationSeq = 0;

  function findFollowIndex(followerId: string, followingId: string): number {
    return follows.findIndex(
      (f) => f.followerId === followerId && f.followingId === followingId,
    );
  }

  const client = {
    user: {
      async findUnique(args: {
        where: { clerkUserId: string };
      }): Promise<{ id: string } | null> {
        const id = usersByClerk.get(args.where.clerkUserId);
        return id ? { id } : null;
      },
    },
    profile: {
      async findUnique(args: {
        where: { username: string };
      }): Promise<{ userId: string } | null> {
        const userId = usersByUsername.get(args.where.username);
        return userId ? { userId } : null;
      },
    },
    follow: {
      // `follow()` inserts DIRECTLY and tolerates the collision rather than
      // upserting, so it can tell a brand-new follow from a repeat click of an
      // already-active button (design Decision 5) — an `upsert` can report
      // neither. The composite PK `[followerId, followingId]` is what raises
      // here, exactly as Postgres would. There is deliberately NO `upsert` arm
      // on this fake any more: reverting the service to one would fail loudly
      // rather than quietly re-opening the repeat-notification hole.
      async create(args: { data: FollowRow }): Promise<FollowRow> {
        const { followerId, followingId } = args.data;
        if (findFollowIndex(followerId, followingId) !== -1) {
          throw uniqueConstraintError(["follower_id", "following_id"]);
        }
        follows.push({ followerId, followingId });
        return { followerId, followingId };
      },
      async deleteMany(args: {
        where: { followerId: string; followingId: string };
      }): Promise<{ count: number }> {
        const { followerId, followingId } = args.where;
        const idx = findFollowIndex(followerId, followingId);
        if (idx === -1) return { count: 0 };
        follows.splice(idx, 1);
        return { count: 1 };
      },
      async count(args: {
        where: { followerId?: string; followingId?: string };
      }): Promise<number> {
        return follows.filter((f) => {
          if (
            args.where.followerId !== undefined &&
            f.followerId !== args.where.followerId
          ) {
            return false;
          }
          if (
            args.where.followingId !== undefined &&
            f.followingId !== args.where.followingId
          ) {
            return false;
          }
          return true;
        }).length;
      },
      async findMany(args: {
        where: { followerId: string };
      }): Promise<{ followingId: string }[]> {
        return follows
          .filter((f) => f.followerId === args.where.followerId)
          .map((f) => ({ followingId: f.followingId }));
      },
    },
    activityEvent: {
      // Mirrors the `activityEvent.findMany` the feed issues: a `userId IN (...)`
      // fan-in filter, `[{ occurredAt desc }, { id desc }]` ordering, `take`, and
      // optional `cursor`+`skip`. The cursor semantics copy activity.service.spec:
      // a well-formed cursor id that matches no row resolves to an empty slice
      // (real Prisma's scalar anchor comparison is NULL against every row), not a
      // silent fallback to "no cursor". Each row nests its actor profile, matching
      // the `user: { select: { profile: {...} } }` shape the service selects.
      async findMany(args: {
        where: { userId: { in: string[] } };
        take: number;
        cursor?: { id: string };
        skip?: number;
      }): Promise<
        (Omit<FeedEventRow, "userId"> & {
          user: { profile: ActorProfile | null };
        })[]
      > {
        const allowed = new Set(args.where.userId.in);
        let rows = activityEvents
          .filter((e) => allowed.has(e.userId))
          .sort((a, b) => {
            const byTime = b.occurredAt.getTime() - a.occurredAt.getTime();
            if (byTime !== 0) return byTime;
            return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
          });
        if (args.cursor) {
          const idx = rows.findIndex((r) => r.id === args.cursor?.id);
          rows = idx >= 0 ? rows.slice(idx + (args.skip ?? 0)) : [];
        }
        return rows.slice(0, args.take).map((e) => ({
          id: e.id,
          type: e.type,
          occurredAt: e.occurredAt,
          payload: e.payload,
          album: e.album,
          review: e.review,
          user: { profile: profilesByUserId.get(e.userId) ?? null },
        }));
      },
    },
    notification: {
      async create(args: {
        data: {
          recipientUserId: string;
          actorUserId: string;
          type: NotificationType;
        };
      }): Promise<{ id: string }> {
        if (control.nextNotificationError !== null) {
          const err = control.nextNotificationError;
          control.nextNotificationError = null;
          throw err;
        }
        // Stands in for `notifications_active_follow_dedup_idx` — the partial
        // UNIQUE index on (recipient, actor, type) scoped to
        // `WHERE read_at IS NULL AND type = 'FOLLOW'` (design Decision 17).
        // Enforcing it HERE, inside the insert, is the whole point: the service
        // deliberately never pre-checks, so the database is the sole arbiter.
        // Faithful in BOTH directions — an already-READ row does not block, or
        // the "notifies again once read" test below would pass for free.
        const blocked =
          args.data.type === NotificationType.FOLLOW &&
          notifications.some(
            (n) =>
              n.recipientUserId === args.data.recipientUserId &&
              n.actorUserId === args.data.actorUserId &&
              n.type === NotificationType.FOLLOW &&
              n.readAt === null,
          );
        if (blocked) {
          throw uniqueConstraintError(["recipient_user_id"]);
        }
        notificationSeq += 1;
        const row: NotificationRow = {
          id: `00000000-0000-4000-8000-00000000000${notificationSeq}`,
          recipientUserId: args.data.recipientUserId,
          actorUserId: args.data.actorUserId,
          type: args.data.type,
          readAt: null,
        };
        notifications.push(row);
        return { id: row.id };
      },
    },
  };

  return {
    prisma: { client } as unknown as PrismaService,
    usersByClerk,
    usersByUsername,
    follows,
    activityEvents,
    profilesByUserId,
    notifications,
    control,
  };
}

/**
 * Builds the P2002 this project's Prisma 7 client raises on a unique collision.
 * The conflicting columns live on `meta.driverAdapterError.cause.constraint`,
 * never the classic `meta.target` (see `prisma-error.util.ts`). Shared by BOTH
 * collisions the follow path tolerates: `Follow`'s composite PK (Decision 5)
 * and `notifications_active_follow_dedup_idx` (Decision 17).
 */
function uniqueConstraintError(
  fields: string[],
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    `Unique constraint failed on the fields: (${fields.join(",")})`,
    {
      code: "P2002",
      clientVersion: "test",
      meta: {
        driverAdapterError: {
          cause: {
            kind: "UniqueConstraintViolation",
            constraint: { fields },
          },
        },
      },
    },
  );
}

describe("SocialService", () => {
  let fake: ReturnType<typeof createFakePrisma>;
  let service: SocialService;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fake = createFakePrisma();
    // The REAL notifier, over the same fake Prisma — see the hook block below.
    service = new SocialService(
      fake.prisma,
      new NotificationsService(fake.prisma, {
        enqueue: vi.fn().mockResolvedValue(undefined),
      } as never),
    );
    warnSpy = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    fake.usersByClerk.set(CALLER_CLERK, CALLER_ID);
    fake.usersByClerk.set(TARGET_CLERK, TARGET_ID);
    fake.usersByUsername.set(TARGET_USERNAME, TARGET_ID);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("follow", () => {
    it("creates a Follow row and reports following:true", async () => {
      const result = await service.follow(CALLER_CLERK, TARGET_USERNAME);

      expect(result).toEqual({ following: true });
      expect(fake.follows).toHaveLength(1);
      expect(fake.follows[0]).toEqual({
        followerId: CALLER_ID,
        followingId: TARGET_ID,
      });
    });

    it("rejects a self-follow with a 400 and creates no row", async () => {
      fake.usersByUsername.set("me", CALLER_ID);

      await expect(service.follow(CALLER_CLERK, "me")).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(fake.follows).toHaveLength(0);
    });

    it("is idempotent: a duplicate follow returns following:true without a second row", async () => {
      await service.follow(CALLER_CLERK, TARGET_USERNAME);
      const again = await service.follow(CALLER_CLERK, TARGET_USERNAME);

      expect(again).toEqual({ following: true });
      expect(fake.follows).toHaveLength(1);
    });

    it("rejects following an unknown / unsynced target with a 404", async () => {
      await expect(
        service.follow(CALLER_CLERK, "ghost"),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(fake.follows).toHaveLength(0);
    });

    it("rejects an unsynced caller with a 404", async () => {
      await expect(
        service.follow("unsynced_clerk_id", TARGET_USERNAME),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(fake.follows).toHaveLength(0);
    });
  });

  describe("unfollow", () => {
    it("deletes the Follow row and reports following:false", async () => {
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });

      const result = await service.unfollow(CALLER_CLERK, TARGET_USERNAME);

      expect(result).toEqual({ following: false });
      expect(fake.follows).toHaveLength(0);
    });

    it("is a no-op when not currently following: reports following:false, no error", async () => {
      const result = await service.unfollow(CALLER_CLERK, TARGET_USERNAME);

      expect(result).toEqual({ following: false });
      expect(fake.follows).toHaveLength(0);
    });

    it("leaves an unrelated follow row untouched", async () => {
      fake.usersByUsername.set("third", THIRD_ID);
      fake.follows.push({ followerId: CALLER_ID, followingId: THIRD_ID });

      await service.unfollow(CALLER_CLERK, TARGET_USERNAME);

      expect(fake.follows).toEqual([
        { followerId: CALLER_ID, followingId: THIRD_ID },
      ]);
    });

    it("rejects unfollowing an unknown / unsynced target with a 404", async () => {
      await expect(
        service.unfollow(CALLER_CLERK, "ghost"),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(fake.follows).toHaveLength(0);
    });

    it("rejects an unsynced caller with a 404", async () => {
      await expect(
        service.unfollow("unsynced_clerk_id", TARGET_USERNAME),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(fake.follows).toHaveLength(0);
    });
  });

  /**
   * The Decision 5 + Decision 17 regression net for the follow → notification
   * hook. These tests wire the REAL {@link NotificationsService} over the SAME
   * in-memory Prisma, so the entire path runs for real: `follow()` reports
   * whether it actually created a row, and the dedup index — not the service —
   * arbitrates whether a notification is minted. A mocked notifier would make
   * every assertion below vacuous, since the two dedup layers it exists to
   * separate both live below `SocialService`.
   *
   * The design's own risk note applies here: `follow()`'s contract is
   * status- and body-preserving, so every pre-existing follow/unfollow test in
   * this file MUST keep passing untouched.
   */
  describe("follow → notification hook", () => {
    it("notifies the followed user exactly once on a first follow", async () => {
      await service.follow(CALLER_CLERK, TARGET_USERNAME);

      expect(fake.notifications).toHaveLength(1);
      expect(fake.notifications[0]).toMatchObject({
        recipientUserId: TARGET_ID,
        actorUserId: CALLER_ID,
        type: NotificationType.FOLLOW,
        readAt: null,
      });
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("does not notify again when an active follow is re-followed, even after the first notification was read", async () => {
      await service.follow(CALLER_CLERK, TARGET_USERNAME);
      // Deliberately clear the dedup index's guard so it CANNOT be what stops
      // the second notification. The only thing left standing is `follow()`
      // knowing the row already existed — which `upsert` could never report.
      fake.notifications[0].readAt = new Date("2026-08-11T09:00:00.000Z");

      const again = await service.follow(CALLER_CLERK, TARGET_USERNAME);

      expect(again).toEqual({ following: true });
      expect(fake.follows).toHaveLength(1);
      expect(fake.notifications).toHaveLength(1);
    });

    it("does not notify on an unfollow → refollow loop while the first notification is unread", async () => {
      await service.follow(CALLER_CLERK, TARGET_USERNAME);
      await service.unfollow(CALLER_CLERK, TARGET_USERNAME);

      const refollow = await service.follow(CALLER_CLERK, TARGET_USERNAME);

      // The Follow row really was recreated, so `created` is true and the hook
      // DID fire — the partial index is what refuses the duplicate, closing the
      // spam vector Decision 5 alone leaves open (Decision 17).
      expect(refollow).toEqual({ following: true });
      expect(fake.follows).toHaveLength(1);
      expect(fake.notifications).toHaveLength(1);
      // An expected refollow is a no-op, not an incident (Decision 6).
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("notifies again on a refollow once the earlier notification has been read", async () => {
      await service.follow(CALLER_CLERK, TARGET_USERNAME);
      fake.notifications[0].readAt = new Date("2026-08-11T09:00:00.000Z");
      await service.unfollow(CALLER_CLERK, TARGET_USERNAME);

      await service.follow(CALLER_CLERK, TARGET_USERNAME);

      // No UNREAD follow notification remained, so the partial index does not
      // apply and a genuinely new follow is legitimately newsworthy again.
      expect(fake.notifications).toHaveLength(2);
      expect(fake.notifications[1]).toMatchObject({
        recipientUserId: TARGET_ID,
        actorUserId: CALLER_ID,
        type: NotificationType.FOLLOW,
        readAt: null,
      });
    });

    it("still follows successfully, and warns exactly once, when the notification write fails", async () => {
      fake.control.nextNotificationError = new Error("connection terminated");

      const result = await service.follow(CALLER_CLERK, TARGET_USERNAME);

      // The follow itself is committed and reported normally; only the
      // best-effort side channel was lost (Decision 6, layer A).
      expect(result).toEqual({ following: true });
      expect(fake.follows).toHaveLength(1);
      expect(fake.notifications).toHaveLength(0);
      // `NotificationsService.notifyFollow` is the sole owner of this log line
      // (it has the most context); `SocialService.notifyNewFollower` swallows
      // the rethrow silently instead of re-warning, so a genuine failure must
      // produce exactly ONE warning, not two — a regression that drops the
      // recipient id, or double-logs the same incident, must fail this test.
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        `Could not create follow notification for user ${TARGET_ID}: connection terminated`,
      );
    });

    it("creates no notification on unfollow, and leaves the earlier one standing", async () => {
      await service.follow(CALLER_CLERK, TARGET_USERNAME);

      await service.unfollow(CALLER_CLERK, TARGET_USERNAME);

      // "X followed you" is a historical record: unfollowing neither mints a
      // new notification nor retracts the old one (spec: there is no `followId`
      // FK precisely so this cannot cascade away).
      expect(fake.follows).toHaveLength(0);
      expect(fake.notifications).toHaveLength(1);
      expect(fake.notifications[0].type).toBe(NotificationType.FOLLOW);
    });
  });

  describe("getSocialStats", () => {
    it("counts followers and following from live rows and reports isFollowing when the caller follows the target", async () => {
      // Target is followed by CALLER and THIRD (2 followers); target follows one
      // user (THIRD) => followingCount 1.
      fake.usersByUsername.set("third", THIRD_ID);
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });
      fake.follows.push({ followerId: THIRD_ID, followingId: TARGET_ID });
      fake.follows.push({ followerId: TARGET_ID, followingId: THIRD_ID });

      const stats = await service.getSocialStats(CALLER_CLERK, TARGET_USERNAME);

      expect(stats).toEqual({
        followerCount: 2,
        followingCount: 1,
        isFollowing: true,
      });
    });

    it("reports zero counts and isFollowing:false for a user with no follows either direction", async () => {
      const stats = await service.getSocialStats(CALLER_CLERK, TARGET_USERNAME);

      expect(stats).toEqual({
        followerCount: 0,
        followingCount: 0,
        isFollowing: false,
      });
    });

    it("reports isFollowing:false when the caller does not follow the target", async () => {
      // Someone else follows the target, but the caller does not.
      fake.usersByUsername.set("third", THIRD_ID);
      fake.follows.push({ followerId: THIRD_ID, followingId: TARGET_ID });

      const stats = await service.getSocialStats(CALLER_CLERK, TARGET_USERNAME);

      expect(stats).toEqual({
        followerCount: 1,
        followingCount: 0,
        isFollowing: false,
      });
    });

    it("degrades to isFollowing:false for an unsynced caller (counts still resolve)", async () => {
      fake.usersByClerk.delete(CALLER_CLERK); // caller has no local row yet
      fake.usersByUsername.set("third", THIRD_ID);
      fake.follows.push({ followerId: THIRD_ID, followingId: TARGET_ID });

      const stats = await service.getSocialStats(CALLER_CLERK, TARGET_USERNAME);

      expect(stats).toEqual({
        followerCount: 1,
        followingCount: 0,
        isFollowing: false,
      });
    });

    it("throws 404 for an unknown target username", async () => {
      await expect(
        service.getSocialStats(CALLER_CLERK, "ghost"),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("getFeed", () => {
    // B (target), C (third), D (fourth) each have an actor profile the feed nests.
    beforeEach(() => {
      fake.profilesByUserId.set(TARGET_ID, {
        username: "target",
        displayName: "Target User",
        avatarUrl: "https://cdn.coda.test/target.jpg",
      });
      fake.profilesByUserId.set(THIRD_ID, {
        username: "third",
        displayName: "Third User",
        avatarUrl: null,
      });
      fake.profilesByUserId.set(FOURTH_ID, {
        username: "fourth",
        displayName: "Fourth User",
        avatarUrl: null,
      });
    });

    function pushEvent(
      overrides: Partial<FeedEventRow> &
        Pick<FeedEventRow, "id" | "userId" | "type" | "occurredAt">,
    ): void {
      fake.activityEvents.push({
        payload: null,
        album: ALBUM,
        review: null,
        ...overrides,
      });
    }

    it("returns only followed users' events, every activity type, most recent first, each with its actor", async () => {
      // A follows B and C, but NOT D.
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });
      fake.follows.push({ followerId: CALLER_ID, followingId: THIRD_ID });

      const bListen = "e1111111-1111-4111-8111-111111111111";
      const bRating = "e2222222-2222-4222-8222-222222222222";
      const cReview = "e3333333-3333-4333-8333-333333333333";
      const dRating = "e4444444-4444-4444-8444-444444444444";

      pushEvent({
        id: bListen,
        userId: TARGET_ID,
        type: ActivityType.LISTEN,
        occurredAt: new Date("2026-07-01T10:00:00.000Z"),
      });
      pushEvent({
        id: bRating,
        userId: TARGET_ID,
        type: ActivityType.RATING,
        occurredAt: new Date("2026-07-03T10:00:00.000Z"),
        payload: { score: 8 },
      });
      pushEvent({
        id: cReview,
        userId: THIRD_ID,
        type: ActivityType.REVIEW,
        occurredAt: new Date("2026-07-02T10:00:00.000Z"),
        review: {
          id: REVIEW_ID,
          body: "A masterpiece.",
          _count: { likes: 3, comments: 2 },
        },
      });
      // D is NOT followed and its event is the most recent — must be excluded.
      pushEvent({
        id: dRating,
        userId: FOURTH_ID,
        type: ActivityType.RATING,
        occurredAt: new Date("2026-07-05T10:00:00.000Z"),
        payload: { score: 10 },
      });

      const page = await service.getFeed(CALLER_CLERK);

      // Only B and C events, strict recency order, D excluded despite being newer.
      expect(page.items.map((i) => i.id)).toEqual([bRating, cReview, bListen]);
      expect(page.items.map((i) => i.type)).toEqual([
        ActivityType.RATING,
        ActivityType.REVIEW,
        ActivityType.LISTEN,
      ]);
      // Payload-derived score and review body render like the personal stream.
      expect(page.items[0].score).toBe(8);
      expect(page.items[1].reviewBody).toBe("A masterpiece.");
      expect(page.items[2].score).toBeNull();
      // Each item carries its actor profile.
      expect(page.items[0].actor).toEqual({
        username: "target",
        displayName: "Target User",
        avatarUrl: "https://cdn.coda.test/target.jpg",
      });
      expect(page.items[1].actor).toEqual({
        username: "third",
        displayName: "Third User",
        avatarUrl: null,
      });
      expect(page.items[0].album.primaryArtistName).toBe("Radiohead");
      expect(page.items[0].album.primaryArtistId).toBe("artist-1");
      expect(page.nextCursor).toBeNull();
    });

    it("surfaces the review id and its like/comment counts for a REVIEW event, and leaves all three null for LISTEN and RATING", async () => {
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });

      const listen = "e8888888-8888-4888-8888-888888888881";
      const rating = "e8888888-8888-4888-8888-888888888882";
      const review = "e8888888-8888-4888-8888-888888888883";

      pushEvent({
        id: listen,
        userId: TARGET_ID,
        type: ActivityType.LISTEN,
        occurredAt: new Date("2026-07-01T10:00:00.000Z"),
      });
      pushEvent({
        id: rating,
        userId: TARGET_ID,
        type: ActivityType.RATING,
        occurredAt: new Date("2026-07-02T10:00:00.000Z"),
        payload: { score: 8 },
      });
      pushEvent({
        id: review,
        userId: TARGET_ID,
        type: ActivityType.REVIEW,
        occurredAt: new Date("2026-07-03T10:00:00.000Z"),
        review: {
          id: REVIEW_ID,
          body: "A masterpiece.",
          _count: { likes: 5, comments: 4 },
        },
      });

      const page = await service.getFeed(CALLER_CLERK);

      // Newest first: REVIEW, RATING, LISTEN.
      expect(page.items.map((i) => i.id)).toEqual([review, rating, listen]);
      expect(page.items[0].reviewId).toBe(REVIEW_ID);
      expect(page.items[0].reviewLikeCount).toBe(5);
      expect(page.items[0].reviewCommentCount).toBe(4);
      // The two non-REVIEW events carry no review relation, so there is neither
      // a target to link to nor engagement to report.
      for (const item of [page.items[1], page.items[2]]) {
        expect(item.reviewId).toBeNull();
        expect(item.reviewLikeCount).toBeNull();
        expect(item.reviewCommentCount).toBeNull();
      }
    });

    it("reports an un-engaged review's counts as 0, never null (a live review with no likes is not a missing review)", async () => {
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });
      pushEvent({
        id: "e9999999-9999-4999-8999-999999999991",
        userId: TARGET_ID,
        type: ActivityType.REVIEW,
        occurredAt: new Date("2026-07-01T10:00:00.000Z"),
        review: {
          id: REVIEW_ID,
          body: "Nobody has engaged with this yet.",
          _count: { likes: 0, comments: 0 },
        },
      });

      const page = await service.getFeed(CALLER_CLERK);

      // A falsy-coalescing projection (`count || null`) would collapse both of
      // these to null and make an unliked review indistinguishable from a
      // deleted one on the card. Nullish coalescing is required.
      expect(page.items[0].reviewLikeCount).toBe(0);
      expect(page.items[0].reviewCommentCount).toBe(0);
      expect(page.items[0].reviewId).toBe(REVIEW_ID);
    });

    it("degrades the review id and both counts to null for a stranded REVIEW event whose review was deleted", async () => {
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });
      // The event's Review FK is SetNull, so a review deleted after the event
      // was emitted leaves the event behind with no relation at all.
      pushEvent({
        id: "e9999999-9999-4999-8999-999999999992",
        userId: TARGET_ID,
        type: ActivityType.REVIEW,
        occurredAt: new Date("2026-07-01T10:00:00.000Z"),
        review: null,
      });

      const page = await service.getFeed(CALLER_CLERK);

      expect(page.items[0].type).toBe(ActivityType.REVIEW);
      expect(page.items[0].reviewBody).toBeNull();
      expect(page.items[0].reviewId).toBeNull();
      expect(page.items[0].reviewLikeCount).toBeNull();
      expect(page.items[0].reviewCommentCount).toBeNull();
    });

    it("does not require reciprocity: a followed user's events appear even if they do not follow back", async () => {
      // A follows B; B does NOT follow A.
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });
      pushEvent({
        id: "e5555555-5555-4555-8555-555555555555",
        userId: TARGET_ID,
        type: ActivityType.LISTEN,
        occurredAt: new Date("2026-07-01T10:00:00.000Z"),
      });

      const page = await service.getFeed(CALLER_CLERK);

      expect(page.items).toHaveLength(1);
      expect(page.items[0].actor.username).toBe("target");
    });

    it("returns an empty page when the caller follows no one", async () => {
      // Events exist, but the caller follows nobody, so none are visible.
      pushEvent({
        id: "e6666666-6666-4666-8666-666666666666",
        userId: TARGET_ID,
        type: ActivityType.LISTEN,
        occurredAt: new Date("2026-07-01T10:00:00.000Z"),
      });

      const page = await service.getFeed(CALLER_CLERK);

      expect(page).toEqual({ items: [], nextCursor: null });
    });

    it("returns an empty page when followed users have no activity", async () => {
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });

      const page = await service.getFeed(CALLER_CLERK);

      expect(page).toEqual({ items: [], nextCursor: null });
    });

    it("degrades to an empty page for an unsynced caller (no local User row)", async () => {
      fake.usersByClerk.delete(CALLER_CLERK);
      // Even with a follow row and events present, an unsynced caller sees nothing.
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });
      pushEvent({
        id: "e7777777-7777-4777-8777-777777777777",
        userId: TARGET_ID,
        type: ActivityType.LISTEN,
        occurredAt: new Date("2026-07-01T10:00:00.000Z"),
      });

      const page = await service.getFeed(CALLER_CLERK);

      expect(page).toEqual({ items: [], nextCursor: null });
    });

    it("cursor-paginates with an id-desc tie-break when events share the same occurredAt", async () => {
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });
      const SAME_TIME = new Date("2026-07-04T10:00:00.000Z");
      const idHigh = "eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2"; // sorts first (id desc)
      const idLow = "eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"; // tied on time, lower id
      const idOlder = "eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0"; // strictly older

      pushEvent({
        id: idLow,
        userId: TARGET_ID,
        type: ActivityType.LISTEN,
        occurredAt: SAME_TIME,
      });
      pushEvent({
        id: idHigh,
        userId: TARGET_ID,
        type: ActivityType.LISTEN,
        occurredAt: SAME_TIME,
      });
      pushEvent({
        id: idOlder,
        userId: TARGET_ID,
        type: ActivityType.LISTEN,
        occurredAt: new Date("2026-07-03T10:00:00.000Z"),
      });

      const first = await service.getFeed(CALLER_CLERK, { limit: 1 });
      expect(first.items.map((i) => i.id)).toEqual([idHigh]);
      expect(first.nextCursor).toBe(idHigh);

      const second = await service.getFeed(CALLER_CLERK, {
        limit: 1,
        cursor: first.nextCursor ?? undefined,
      });
      expect(second.items.map((i) => i.id)).toEqual([idLow]);
      expect(second.nextCursor).toBe(idLow);

      const third = await service.getFeed(CALLER_CLERK, {
        limit: 1,
        cursor: second.nextCursor ?? undefined,
      });
      expect(third.items.map((i) => i.id)).toEqual([idOlder]);
      expect(third.nextCursor).toBeNull();

      const allIds = [...first.items, ...second.items, ...third.items].map(
        (i) => i.id,
      );
      expect(allIds).toEqual([idHigh, idLow, idOlder]);
      expect(new Set(allIds).size).toBe(3);
    });

    it("rejects a malformed cursor with a 400", async () => {
      fake.follows.push({ followerId: CALLER_ID, followingId: TARGET_ID });

      await expect(
        service.getFeed(CALLER_CLERK, { cursor: "not-a-uuid" }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
