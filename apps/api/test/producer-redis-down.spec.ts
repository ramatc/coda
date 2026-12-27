import { afterEach, describe, expect, it } from "vitest";
import type { ConfigService } from "@nestjs/config";
import { CatalogQueue } from "../src/catalog-import/catalog-queue.js";
import {
  ENQUEUE_DEADLINE_MS,
  withEnqueueDeadline,
} from "../src/catalog-import/enqueue-deadline.js";
import type { SpotifyCheckpointStore } from "../src/catalog-import/spotify-checkpoint.store.js";
import { NotificationEmailQueue } from "../src/notifications/notification-email.queue.js";
import { RecoQueue } from "../src/recommendations/reco.queue.js";

/**
 * Real BullMQ and ioredis against a port nothing listens on: the stall this
 * guards against lives inside BullMQ (it waits for `ready` with no limit), so a
 * mocked queue could not show it.
 */
const config = {
  get: () => "redis://127.0.0.1:1",
} as unknown as ConfigService;

const checkpoint = {
  get: async () => null,
} as unknown as SpotifyCheckpointStore;

const reco = () => {
  const queue = new RecoQueue(config);
  return { queue, enqueue: () => queue.enqueueDebouncedGeneration("user-1") };
};
const email = () => {
  const queue = new NotificationEmailQueue(config);
  return { queue, enqueue: () => queue.enqueue("notification-1") };
};
const seed = () => {
  const queue = new CatalogQueue(config, checkpoint);
  return { queue, enqueue: () => queue.enqueueSeed(50) };
};

describe("queue producers while Redis is down", () => {
  let created: { onModuleDestroy(): Promise<void> } | undefined;

  afterEach(async () => {
    // Shutdown must not stall on the unreachable Redis either.
    await created?.onModuleDestroy();
    created = undefined;
  });

  it.each([
    ["recommendation regeneration", reco],
    ["notification email", email],
    ["catalog seed", seed],
  ])(
    "rejects a %s enqueue instead of stalling the request",
    async (_label, create) => {
      const { queue, enqueue } = create();
      created = queue;
      const startedAt = Date.now();

      await expect(enqueue()).rejects.toThrow(/Redis/);

      expect(Date.now() - startedAt).toBeLessThan(ENQUEUE_DEADLINE_MS + 1500);
    },
    8000,
  );
});

describe("withEnqueueDeadline", () => {
  it("returns the result of an enqueue that finishes in time", async () => {
    await expect(withEnqueueDeadline(Promise.resolve("job"))).resolves.toBe(
      "job",
    );
  });

  it("passes a failure through unchanged", async () => {
    const failure = new Error("boom");
    await expect(withEnqueueDeadline(Promise.reject(failure))).rejects.toBe(
      failure,
    );
  });
});
