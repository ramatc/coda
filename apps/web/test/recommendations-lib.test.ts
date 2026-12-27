import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dismissRecommendation,
  fetchRecommendations,
  type Recommendation,
} from "../lib/recommendations";

const RECOMMENDATION: Recommendation = {
  id: "rec-1",
  score: 0.72,
  reason: { topGenre: "Rock", matchedArtist: true },
  album: {
    id: "album-1",
    title: "OK Computer",
    coverUrl: null,
    releaseYear: 1997,
    primaryArtistId: "artist-1",
    primaryArtistName: "Radiohead",
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchRecommendations", () => {
  it("returns the recommendations on a successful response", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({ status: "ok", items: [RECOMMENDATION] }),
          { status: 200 },
        ),
      );

    const result = await fetchRecommendations("test-token");

    expect(result).toEqual({
      kind: "loaded",
      status: "ok",
      items: [RECOMMENDATION],
    });
    const url = fetchMock.mock.calls[0]?.[0];
    expect(String(url)).toContain("/recommendations");
    const init = fetchMock.mock.calls[0]?.[1];
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-token",
    );
  });

  it("passes an empty-list status through so the UI can explain it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: "exhausted", items: [] }), {
        status: 200,
      }),
    );

    expect(await fetchRecommendations("test-token")).toEqual({
      kind: "loaded",
      status: "exhausted",
      items: [],
    });
  });

  it("reports an error (not an empty list) on a non-OK response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("nope", { status: 500 }),
    );

    expect(await fetchRecommendations("test-token")).toEqual({ kind: "error" });
  });

  it("reports an error on a network failure", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));

    expect(await fetchRecommendations(null)).toEqual({ kind: "error" });
  });

  it("reports an error when a 200 carries an unexpected shape", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify([RECOMMENDATION]), { status: 200 }),
    );

    expect(await fetchRecommendations("test-token")).toEqual({ kind: "error" });
  });
});

describe("dismissRecommendation", () => {
  it("POSTs to the dismiss endpoint with the encoded id and auth header", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 200 }));

    await dismissRecommendation("test-token", "rec-1");

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/recommendations/rec-1/dismiss");
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-token",
    );
  });

  it("throws on a non-OK response (so the island keeps the card)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("nope", { status: 404 }),
    );

    await expect(
      dismissRecommendation("test-token", "rec-1"),
    ).rejects.toThrow();
  });
});
