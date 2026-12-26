import { afterEach, describe, expect, it, vi } from "vitest";
import { trackEvents } from "../lib/events";

const ALBUM = "22222222-2222-4222-8222-222222222222";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("trackEvents", () => {
  it("POSTs the batch to /events with auth and keepalive", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 202 }));

    await trackEvents("test-token", [
      { type: "recommendation_opened", albumId: ALBUM },
    ]);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toMatch(/\/events$/);
    expect(init?.method).toBe("POST");
    expect(init?.keepalive).toBe(true);
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-token",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      events: [{ type: "recommendation_opened", albumId: ALBUM }],
    });
  });

  it("splits more than 50 events into several requests", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 202 }));

    await trackEvents(
      "t",
      Array.from({ length: 51 }, () => ({
        type: "recommendation_impression" as const,
        albumId: ALBUM,
      })),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends nothing for an empty batch", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");

    await trackEvents("t", []);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a network failure", () => Promise.reject(new Error("offline"))],
    [
      "a server error",
      () => Promise.resolve(new Response("x", { status: 500 })),
    ],
  ])(
    "never throws on %s (analytics must not break the action)",
    async (_l, impl) => {
      vi.spyOn(globalThis, "fetch").mockImplementation(impl);

      await expect(
        trackEvents("t", [{ type: "recommendation_saved", albumId: ALBUM }]),
      ).resolves.toBeUndefined();
    },
  );
});
