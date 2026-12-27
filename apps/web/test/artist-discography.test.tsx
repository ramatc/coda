// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ArtistAlbum, ArtistAlbumsPage } from "@coda/types";

const fetchArtistAlbums = vi.fn();
const markWantToListen = vi.fn();
const unmarkWantToListen = vi.fn();
const markListened = vi.fn();
const rateAlbum = vi.fn();
const refresh = vi.fn();
const replace = vi.fn();

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ getToken: () => Promise.resolve("tok") }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, replace }) }));
vi.mock("../lib/artists", () => ({
  fetchArtistAlbums: (...a: unknown[]) => fetchArtistAlbums(...a),
}));
vi.mock("../lib/want-to-listen", () => ({
  markWantToListen: (...a: unknown[]) => markWantToListen(...a),
  unmarkWantToListen: (...a: unknown[]) => unmarkWantToListen(...a),
}));
vi.mock("../lib/albums", () => ({
  markListened: (...a: unknown[]) => markListened(...a),
  rateAlbum: (...a: unknown[]) => rateAlbum(...a),
}));

const { ArtistDiscography } =
  await import("../app/artists/[id]/artist-discography");

const ARTIST_ID = "22222222-2222-4222-8222-222222222222";
const id = (n: number) => `33333333-3333-4333-8333-00000000000${n}`;
const album = (
  n: number,
  viewer: ArtistAlbum["viewer"] = null,
): ArtistAlbum => ({
  id: id(n),
  title: `Album ${n}`,
  coverUrl: null,
  releaseYear: 2010 + n,
  average: n === 1 ? 8.25 : null,
  ratingCount: n === 1 ? 4 : 0,
  viewer,
});
const page = (
  items: ArtistAlbum[],
  extra: Partial<ArtistAlbumsPage> = {},
): ArtistAlbumsPage => ({
  items,
  total: items.length,
  nextCursor: null,
  popularityAvailable: false,
  ...extra,
});
const fresh = { resolved: false, score: null, wantToListenId: null };

beforeEach(() => {
  for (const m of [
    fetchArtistAlbums,
    markWantToListen,
    unmarkWantToListen,
    markListened,
    rateAlbum,
    refresh,
    replace,
  ]) {
    m.mockReset();
  }
});
afterEach(cleanup);

describe("ArtistDiscography", () => {
  it("renders the server page with album links and no nested links", () => {
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn={false}
        initialPage={page([album(1), album(2)])}
      />,
    );
    const link = screen.getByRole("link", { name: /Album 1/ });
    expect(link.getAttribute("href")).toBe(`/albums/${id(1)}`);
    expect(link.querySelector("a, button")).toBeNull();
    expect(screen.getByText("8.3")).toBeTruthy();
    expect(fetchArtistAlbums).not.toHaveBeenCalled();
  });

  it("hides personal filters and actions for anonymous visitors", () => {
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn={false}
        initialPage={page([album(1)])}
      />,
    );
    expect(screen.queryByRole("group", { name: /filter/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("offers the popularity sort only when the data exists", () => {
    const { rerender } = render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn={false}
        initialPage={page([album(1)])}
      />,
    );
    const options = () =>
      within(screen.getByLabelText("Sort"))
        .getAllByRole("option")
        .map((o) => o.textContent);
    expect(options()).toEqual(["Newest", "Oldest", "Top rated"]);
    rerender(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn={false}
        initialPage={page([album(1)], { popularityAvailable: true })}
      />,
    );
    expect(options()).toEqual(["Newest", "Oldest", "Top rated", "Popular"]);
  });

  it("refetches from the first page when sort or filter change", async () => {
    fetchArtistAlbums.mockResolvedValue(page([album(2, fresh)]));
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn
        initialPage={page([album(1, fresh)])}
      />,
    );
    fireEvent.change(screen.getByLabelText("Sort"), {
      target: { value: "oldest" },
    });
    await screen.findByRole("link", { name: /Album 2/ });
    expect(fetchArtistAlbums).toHaveBeenLastCalledWith(
      "tok",
      ARTIST_ID,
      { sort: "oldest", filter: "all", cursor: null },
      expect.any(AbortSignal),
    );
    fireEvent.click(
      within(screen.getByRole("group", { name: /filter/i })).getByRole(
        "button",
        { name: "Unheard" },
      ),
    );
    await waitFor(() =>
      expect(fetchArtistAlbums).toHaveBeenLastCalledWith(
        "tok",
        ARTIST_ID,
        { sort: "oldest", filter: "unheard", cursor: null },
        expect.any(AbortSignal),
      ),
    );
    expect(
      screen
        .getByRole("button", { name: "Unheard" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("appends the next page with Show more", async () => {
    fetchArtistAlbums.mockResolvedValue(page([album(3)], { total: 3 }));
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn={false}
        initialPage={page([album(1), album(2)], { total: 3, nextCursor: "2" })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /show more/i }));
    await screen.findByRole("link", { name: /Album 3/ });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(fetchArtistAlbums.mock.calls[0]![2]).toEqual({
      sort: "newest",
      filter: "all",
      cursor: "2",
    });
    expect(screen.queryByRole("button", { name: /show more/i })).toBeNull();
  });

  it("shows an empty state per filter", async () => {
    fetchArtistAlbums.mockResolvedValue(page([]));
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn
        initialPage={page([album(1, fresh)])}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    expect(
      await screen.findByText(/none of this artist's albums in your queue/i),
    ).toBeTruthy();
  });

  it("shows a retryable error when a page fails", async () => {
    fetchArtistAlbums
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(page([album(2, fresh)]));
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn
        initialPage={page([album(1, fresh)])}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Listened" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not load/i,
    );
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await screen.findByRole("link", { name: /Album 2/ });
  });

  it("saves optimistically and rolls back on failure", async () => {
    markWantToListen
      .mockResolvedValueOnce({ id: "w1" })
      .mockRejectedValueOnce(new Error("nope"));
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn
        initialPage={page([album(1, fresh), album(2, fresh)])}
      />,
    );
    const [save1, save2] = screen.getAllByRole("button", {
      name: /^Save Album/,
    });
    fireEvent.click(save1!);
    expect(save1!.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(markWantToListen).toHaveBeenCalledWith("tok", id(1));
    fireEvent.click(save2!);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(save2!.getAttribute("aria-pressed")).toBe("false");
  });

  it("unsaves a saved album", async () => {
    unmarkWantToListen.mockResolvedValue(undefined);
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn
        initialPage={page([album(1, { ...fresh, wantToListenId: id(9) })])}
      />,
    );
    const save = screen.getByRole("button", { name: /^Saved Album/ });
    expect(save.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(save);
    await waitFor(() =>
      expect(unmarkWantToListen).toHaveBeenCalledWith("tok", id(1)),
    );
  });

  it("logs a listen, then offers an optional rating", async () => {
    markListened.mockResolvedValue(undefined);
    rateAlbum.mockResolvedValue(undefined);
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn
        initialPage={page([album(2, fresh)])}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /mark album 2 as listened/i }),
    );
    await screen.findByText(/rate it\?/i);
    expect(markListened).toHaveBeenCalledWith("tok", id(2));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(screen.queryByText(/rate it\?/i)).toBeNull());
    const card = screen.getByRole("listitem");
    expect(within(card).getByText(/listened/i)).toBeTruthy();
    expect(
      within(card).queryByRole("button", { name: /^Save Album/ }),
    ).toBeNull();
  });

  it("marks personal activity on resolved albums", () => {
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn
        initialPage={page([
          album(1, { resolved: true, score: 9, wantToListenId: null }),
        ])}
      />,
    );
    const card = screen.getByRole("listitem");
    expect(
      within(card).getByLabelText("Your rating: 9 out of 10"),
    ).toBeTruthy();
    expect(within(card).queryByRole("button")).toBeNull();
  });

  it("keeps the view in the URL so Back restores it", async () => {
    fetchArtistAlbums.mockResolvedValue(page([album(2, fresh)]));
    render(
      <ArtistDiscography
        artistId={ARTIST_ID}
        signedIn
        initialPage={page([album(1, fresh)])}
        initialSort="oldest"
        initialFilter="unheard"
      />,
    );
    expect((screen.getByLabelText("Sort") as HTMLSelectElement).value).toBe(
      "oldest",
    );
    expect(
      screen
        .getByRole("button", { name: "Unheard" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    await waitFor(() =>
      expect(replace).toHaveBeenLastCalledWith("?sort=oldest", {
        scroll: false,
      }),
    );
    fireEvent.change(screen.getByLabelText("Sort"), {
      target: { value: "newest" },
    });
    await waitFor(() =>
      expect(replace).toHaveBeenLastCalledWith("?", { scroll: false }),
    );
  });
});
