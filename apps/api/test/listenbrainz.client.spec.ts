import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigService } from "@nestjs/config";
import { ListenBrainzClient } from "../src/catalog-import/listenbrainz.client.js";

const CONFIG: Record<string, string> = {
  MUSICBRAINZ_USER_AGENT: "Coda/1.0 (https://coda.test)",
};

function makeClient(
  overrides: Record<string, string> = {},
): ListenBrainzClient {
  const map: Record<string, string> = { ...CONFIG, ...overrides };
  return new ListenBrainzClient({
    get: (key: string) => map[key],
  } as unknown as ConfigService);
}

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    statusText: ok ? "OK" : "Error",
    json: async () => body,
  } as unknown as Response;
}

describe("ListenBrainzClient", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts the release-group mbids and returns listeners by mbid", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse([
        {
          release_group_mbid: "rg-1",
          total_listen_count: 1000,
          total_user_count: 10,
        },
        {
          release_group_mbid: "rg-2",
          total_listen_count: null,
          total_user_count: null,
        },
      ]),
    );

    const counts = await makeClient().getListenerCounts(["rg-1", "rg-2"]);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://api.listenbrainz.org/1/popularity/release-group",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      release_group_mbids: ["rg-1", "rg-2"],
    });
    expect(init.headers["user-agent"]).toBe("Coda/1.0 (https://coda.test)");
    // An album ListenBrainz has no data for is left out, not reported as 0.
    expect([...counts]).toEqual([["rg-1", 10]]);
  });

  it("uses the public host when the base URL override is left blank", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await makeClient({ LISTENBRAINZ_BASE_URL: "" }).getListenerCounts(["rg-1"]);

    expect(String(fetchMock.mock.calls[0]![0])).toContain(
      "https://api.listenbrainz.org/",
    );
  });

  it("does not call the API without mbids", async () => {
    expect((await makeClient().getListenerCounts([])).size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waits for the rate limit to reset and retries once", async () => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockResolvedValueOnce({
          ...jsonResponse({}, false, 429),
          headers: new Headers({ "X-RateLimit-Reset-In": "7" }),
        })
        .mockResolvedValueOnce(
          jsonResponse([{ release_group_mbid: "rg-1", total_user_count: 10 }]),
        );

      const pending = makeClient().getListenerCounts(["rg-1"]);
      await vi.advanceTimersByTimeAsync(6_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);

      expect((await pending).get("rg-1")).toBe(10);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws on a failed response", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}, false, 503));

    await expect(makeClient().getListenerCounts(["rg-1"])).rejects.toThrow(
      "ListenBrainz popularity request failed: 503",
    );
  });

  it("fails fast when the User-Agent is not configured", async () => {
    await expect(
      makeClient({ MUSICBRAINZ_USER_AGENT: "" }).getListenerCounts(["rg-1"]),
    ).rejects.toThrow("MUSICBRAINZ_USER_AGENT");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
