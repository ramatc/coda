import { beforeEach, describe, expect, it } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { ProductEventsService } from "../src/product-events/product-events.service.js";
import type { PrismaService } from "../src/prisma/prisma.service.js";

const CLERK_ID = "clerk_1";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const ALBUM_1 = "22222222-2222-4222-8222-222222222222";
const ALBUM_2 = "33333333-3333-4333-8333-333333333333";
const REC_1 = "44444444-4444-4444-8444-444444444444";

interface StoredEvent {
  userId: string;
  type: string;
  albumId: string;
  recommendationId: string | null;
  occurredAt: Date;
  day: Date;
}

/**
 * In-memory Prisma stand-in: `user.findUnique` by clerk id and
 * `productEvent.createMany` honoring `skipDuplicates` against the
 * (userId, type, albumId, day) unique key, like the real index.
 */
function createFakePrisma() {
  const users = new Map<string, string>();
  const events: StoredEvent[] = [];
  const key = (e: StoredEvent) =>
    `${e.userId}|${e.type}|${e.albumId}|${e.day.toISOString()}`;

  const client = {
    user: {
      findUnique: async (args: { where: { clerkUserId: string } }) => {
        const id = users.get(args.where.clerkUserId);
        return id ? { id } : null;
      },
    },
    productEvent: {
      createMany: async (args: {
        data: StoredEvent[];
        skipDuplicates?: boolean;
      }) => {
        let count = 0;
        for (const row of args.data) {
          const exists = events.some((e) => key(e) === key(row));
          if (exists && args.skipDuplicates) continue;
          if (exists) throw new Error("unique violation");
          events.push(row);
          count += 1;
        }
        return { count };
      },
    },
  };

  return { prisma: { client } as unknown as PrismaService, users, events };
}

describe("ProductEventsService.record", () => {
  let fake: ReturnType<typeof createFakePrisma>;
  let now: Date;
  let service: ProductEventsService;

  beforeEach(() => {
    fake = createFakePrisma();
    fake.users.set(CLERK_ID, USER_ID);
    now = new Date("2026-12-26T23:30:00.000Z");
    service = new ProductEventsService(fake.prisma, () => now);
  });

  it("stores each event for the caller with the server's time and UTC day", async () => {
    const result = await service.record(CLERK_ID, {
      events: [
        {
          type: "recommendation_impression",
          albumId: ALBUM_1,
          recommendationId: REC_1,
        },
        { type: "listening_queue_removed", albumId: ALBUM_2 },
      ],
    });

    expect(result).toEqual({ recorded: 2 });
    expect(fake.events).toEqual([
      {
        userId: USER_ID,
        type: "RECOMMENDATION_IMPRESSION",
        albumId: ALBUM_1,
        recommendationId: REC_1,
        occurredAt: now,
        day: new Date("2026-12-26T00:00:00.000Z"),
      },
      {
        userId: USER_ID,
        type: "LISTENING_QUEUE_REMOVED",
        albumId: ALBUM_2,
        recommendationId: null,
        occurredAt: now,
        day: new Date("2026-12-26T00:00:00.000Z"),
      },
    ]);
  });

  it("counts an impression of the same album once per day", async () => {
    const body = {
      events: [
        { type: "recommendation_impression" as const, albumId: ALBUM_1 },
      ],
    };

    await service.record(CLERK_ID, body);
    const second = await service.record(CLERK_ID, body);
    now = new Date("2026-12-27T08:00:00.000Z");
    const nextDay = await service.record(CLERK_ID, body);

    expect(second).toEqual({ recorded: 0 });
    expect(nextDay).toEqual({ recorded: 1 });
    expect(fake.events).toHaveLength(2);
  });

  it.each([
    ["an unknown type", { events: [{ type: "page_view", albumId: ALBUM_1 }] }],
    [
      "a non-uuid album id",
      { events: [{ type: "recommendation_opened", albumId: "x" }] },
    ],
    ["an empty batch", { events: [] }],
    [
      "more than 50 events",
      {
        events: Array.from({ length: 51 }, () => ({
          type: "recommendation_impression",
          albumId: ALBUM_1,
        })),
      },
    ],
    ["a missing body", undefined],
  ])("rejects %s with a 400 and stores nothing", async (_label, body) => {
    await expect(service.record(CLERK_ID, body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fake.events).toHaveLength(0);
  });

  it("404s for an unsynced caller and stores nothing", async () => {
    fake.users.clear();

    await expect(
      service.record(CLERK_ID, {
        events: [{ type: "recommendation_opened", albumId: ALBUM_1 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(fake.events).toHaveLength(0);
  });
});
