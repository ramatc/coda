import { afterEach, describe, expect, it, vi } from "vitest";
import { ARTIST_NOT_FOUND, fetchArtistDetail } from "../lib/artists";

const ARTIST = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Travis Scott",
  imageUrl: null,
  genres: [],
  albumCount: 0,
  coverMosaic: [],
  topRated: [],
  featuredReviews: [],
  viewer: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchArtistDetail", () => {
  it("reads anonymously without an Authorization header and never caches", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(ARTIST), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchArtistDetail(null, ARTIST.id)).resolves.toEqual(ARTIST);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(new RegExp(`/artists/${ARTIST.id}$`));
    expect(init).toMatchObject({ headers: {}, cache: "no-store" });
  });

  it("sends the viewer's token when signed in", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(ARTIST), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await fetchArtistDetail("tok", ARTIST.id);
    expect(fetchMock.mock.calls[0]![1].headers).toEqual({
      Authorization: "Bearer tok",
    });
  });

  it.each([404, 400])("maps %s to the not-found sentinel", async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status })),
    );
    await expect(fetchArtistDetail(null, "x")).resolves.toBe(ARTIST_NOT_FOUND);
  });

  it("throws on other failures and on a malformed payload", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 500 })),
    );
    await expect(fetchArtistDetail(null, ARTIST.id)).rejects.toThrow();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ name: 1 }), { status: 200 }),
        ),
    );
    await expect(fetchArtistDetail(null, ARTIST.id)).rejects.toThrow();
  });
});
