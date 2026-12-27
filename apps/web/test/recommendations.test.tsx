// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Recommendations } from "../app/home/recommendations";
import type { Recommendation } from "../lib/recommendations";
import { dismissRecommendation } from "../lib/recommendations";
import { markWantToListen, unmarkWantToListen } from "../lib/want-to-listen";
import { markListened, rateAlbum } from "../lib/albums";
import { trackEvents } from "../lib/events";

vi.mock("../lib/events", () => ({ trackEvents: vi.fn() }));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ getToken: vi.fn().mockResolvedValue("test-token") }),
}));

const refreshMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

// Render next/link as a plain anchor so the island renders without a router
// context (same spirit as the activity-feed / search-results tests).
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("../lib/recommendations", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../lib/recommendations")>();
  return { ...actual, dismissRecommendation: vi.fn() };
});

vi.mock("../lib/want-to-listen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/want-to-listen")>();
  return {
    ...actual,
    markWantToListen: vi.fn(),
    unmarkWantToListen: vi.fn(),
  };
});

vi.mock("../lib/albums", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/albums")>();
  return { ...actual, markListened: vi.fn(), rateAlbum: vi.fn() };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  refreshMock.mockClear();
  vi.mocked(dismissRecommendation).mockReset().mockResolvedValue(undefined);
  vi.mocked(markWantToListen)
    .mockReset()
    .mockResolvedValue({ id: "w1", albumId: "album-1", createdAt: "" });
  vi.mocked(unmarkWantToListen).mockReset().mockResolvedValue(undefined);
  vi.mocked(markListened).mockReset().mockResolvedValue(undefined);
  vi.mocked(rateAlbum).mockReset().mockResolvedValue(undefined);
  vi.mocked(trackEvents).mockReset().mockResolvedValue(undefined);
});

/** Every event the island sent, flattened across calls. */
function sentEvents() {
  return vi.mocked(trackEvents).mock.calls.flatMap(([, events]) => events);
}

describe("Recommendation analytics", () => {
  it("records one impression per visible card on render", async () => {
    render(<Recommendations result={OK(ITEMS)} />);

    await waitFor(() => expect(trackEvents).toHaveBeenCalled());
    expect(sentEvents()).toEqual(
      ITEMS.map((item) => ({
        type: "recommendation_impression",
        albumId: item.album.id,
        recommendationId: item.id,
      })),
    );
  });

  it("records nothing on a load error", async () => {
    render(<Recommendations result={{ kind: "error" }} />);

    await Promise.resolve();
    expect(trackEvents).not.toHaveBeenCalled();
  });

  it("records an open when the album link is followed", async () => {
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByText("OK Computer").closest("a")!);

    await waitFor(() =>
      expect(sentEvents()).toContainEqual({
        type: "recommendation_opened",
        albumId: "album-1",
        recommendationId: ITEMS[0]!.id,
      }),
    );
  });

  it.each([
    ["Save OK Computer", "recommendation_saved"],
    ["Not for me: OK Computer", "recommendation_dismissed"],
    ["Mark OK Computer as listened", "recommendation_listened"],
  ])("records %s as %s once it succeeds", async (label, type) => {
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText(label));

    await waitFor(() =>
      expect(sentEvents()).toContainEqual({
        type,
        albumId: "album-1",
        recommendationId: ITEMS[0]!.id,
      }),
    );
  });

  it("records a rating given right after the listen", async () => {
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Mark OK Computer as listened"));
    fireEvent.click(await screen.findByLabelText("Rate 7 out of 10"));

    await waitFor(() =>
      expect(sentEvents()).toContainEqual({
        type: "recommendation_rated",
        albumId: "album-1",
        recommendationId: ITEMS[0]!.id,
      }),
    );
  });

  it("records nothing for a save that failed", async () => {
    vi.mocked(markWantToListen).mockRejectedValueOnce(new Error("nope"));
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Save OK Computer"));

    await screen.findByRole("alert");
    expect(sentEvents().map((e) => e.type)).not.toContain(
      "recommendation_saved",
    );
  });
});

const OK = (items: Recommendation[]) =>
  ({ kind: "loaded", status: "ok", items }) as const;

describe("Recommendation card actions", () => {
  it("orders the actions Save, Listened, Not for me, with Save first", () => {
    render(<Recommendations result={OK(ITEMS)} />);

    const card = screen.getByLabelText("Save OK Computer").closest("li")!;
    const labels = [...card.querySelectorAll("button")].map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(labels).toEqual([
      "Save OK Computer",
      "Mark OK Computer as listened",
      "Not for me: OK Computer",
    ]);
  });

  it("saves with one click: hides the card at once and offers Undo", async () => {
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Save OK Computer"));

    expect(screen.queryByText("OK Computer")).toBeNull();
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(/saved to your queue/i);
    expect(markWantToListen).toHaveBeenCalledWith("test-token", "album-1");
  });

  it("undo removes the album from the queue and brings the card back", async () => {
    render(<Recommendations result={OK(ITEMS)} />);
    fireEvent.click(screen.getByLabelText("Save OK Computer"));

    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(unmarkWantToListen).toHaveBeenCalledWith("test-token", "album-1"),
    );
    await waitFor(() => expect(screen.getByText("OK Computer")).toBeDefined());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("rolls the card back and shows the error when saving fails", async () => {
    vi.mocked(markWantToListen).mockRejectedValueOnce(
      new Error("Could not add this album to your want-to-listen list."),
    );
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Save OK Computer"));

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not add/i,
    );
    expect(screen.getByText("OK Computer")).toBeDefined();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("treats an already-saved album as saved, not as an error", async () => {
    vi.mocked(markWantToListen).mockRejectedValueOnce(
      new Error("This album is already on your want-to-listen list."),
    );
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Save OK Computer"));

    expect((await screen.findByRole("status")).textContent).toMatch(
      /saved to your queue/i,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("OK Computer")).toBeNull();
  });

  it("logs a listen without leaving home, then offers an optional rating", async () => {
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Mark OK Computer as listened"));

    await waitFor(() =>
      expect(markListened).toHaveBeenCalledWith("test-token", "album-1"),
    );
    fireEvent.click(await screen.findByLabelText("Rate 8 out of 10"));
    await waitFor(() =>
      expect(rateAlbum).toHaveBeenCalledWith("test-token", "album-1", 8),
    );
    await waitFor(() => expect(screen.queryByText("OK Computer")).toBeNull());
  });

  it("moves keyboard focus into the rating prompt after logging a listen", async () => {
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Mark OK Computer as listened"));

    const firstStep = await screen.findByLabelText("Rate 1 out of 10");
    await waitFor(() => expect(document.activeElement).toBe(firstStep));
  });

  it("shows the saved notice as an overlay so the cards do not shift when it closes", async () => {
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Save OK Computer"));

    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("Saved to your queue");
    expect(notice.className).toMatch(/\bfixed\b/);
  });

  it("keeps the rating prompt open when a refresh drops the just-listened album", async () => {
    const { rerender } = render(<Recommendations result={OK(ITEMS)} />);
    fireEvent.click(screen.getByLabelText("Mark OK Computer as listened"));
    await screen.findByText("Logged. Rate it?");

    // Another card's action refreshes the page; the server now excludes the
    // listened album, so the new result no longer carries it.
    rerender(<Recommendations result={OK(ITEMS.slice(1))} />);

    expect(screen.getByText("OK Computer")).toBeDefined();
    fireEvent.click(screen.getByLabelText("Rate 6 out of 10"));
    await waitFor(() =>
      expect(rateAlbum).toHaveBeenCalledWith("test-token", "album-1", 6),
    );
    await waitFor(() => expect(screen.queryByText("OK Computer")).toBeNull());
  });

  it("lets the user skip the rating after logging a listen", async () => {
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Mark OK Computer as listened"));
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));

    expect(screen.queryByText("OK Computer")).toBeNull();
    expect(rateAlbum).not.toHaveBeenCalled();
  });

  it("keeps the card and shows the error when logging the listen fails", async () => {
    vi.mocked(markListened).mockRejectedValueOnce(
      new Error("Could not mark this album as listened."),
    );
    render(<Recommendations result={OK(ITEMS)} />);

    fireEvent.click(screen.getByLabelText("Mark OK Computer as listened"));

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not mark/i,
    );
    expect(screen.getByText("OK Computer")).toBeDefined();
    expect(screen.queryByLabelText("Rate 8 out of 10")).toBeNull();
  });
});

const ITEMS: Recommendation[] = [
  {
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
  },
  {
    id: "rec-2",
    score: 0.4,
    reason: { topGenre: "Jazz", matchedArtist: false },
    album: {
      id: "album-2",
      title: "Blue Train",
      coverUrl: null,
      releaseYear: 1957,
      primaryArtistId: "artist-2",
      primaryArtistName: "John Coltrane",
    },
  },
];

describe("Recommendations island", () => {
  it("renders each recommendation card linking to its album detail page", () => {
    render(
      <Recommendations
        result={{ kind: "loaded", status: "ok", items: ITEMS }}
      />,
    );

    expect(screen.getByText("OK Computer")).toBeDefined();
    expect(screen.getByText("Blue Train")).toBeDefined();
    // Artist-match reason vs genre-only reason.
    expect(screen.getByText("Because you follow this artist")).toBeDefined();
    expect(screen.getByText("Because you like Jazz")).toBeDefined();

    const links = screen.getAllByRole("link");
    const hrefs = links.map((link) => link.getAttribute("href"));
    expect(hrefs).toContain("/albums/album-1");
    expect(hrefs).toContain("/albums/album-2");
  });

  it("dismisses a recommendation: calls the API, hides the card, refreshes", async () => {
    render(
      <Recommendations
        result={{ kind: "loaded", status: "ok", items: ITEMS }}
      />,
    );

    fireEvent.click(screen.getByLabelText("Not for me: OK Computer"));

    await waitFor(() => {
      expect(dismissRecommendation).toHaveBeenCalledWith("test-token", "rec-1");
    });
    await waitFor(() => {
      expect(screen.queryByText("OK Computer")).toBeNull();
    });
    expect(refreshMock).toHaveBeenCalled();
    // The other card is untouched.
    expect(screen.getByText("Blue Train")).toBeDefined();
  });

  it("keeps the card and shows an error when the dismiss fails", async () => {
    vi.mocked(dismissRecommendation).mockRejectedValueOnce(
      new Error("Could not dismiss this recommendation."),
    );

    render(
      <Recommendations
        result={{ kind: "loaded", status: "ok", items: ITEMS }}
      />,
    );
    fireEvent.click(screen.getByLabelText("Not for me: OK Computer"));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeDefined();
    });
    // Not optimistically removed on failure.
    expect(screen.getByText("OK Computer")).toBeDefined();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("does not surface a refresh failure after a successful dismiss", async () => {
    const consoleErrorMock = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const refreshFailure = new Error("refresh blew up");
    refreshMock.mockImplementationOnce(() => {
      throw refreshFailure;
    });

    render(
      <Recommendations
        result={{ kind: "loaded", status: "ok", items: ITEMS }}
      />,
    );
    fireEvent.click(screen.getByLabelText("Not for me: OK Computer"));

    await waitFor(() => {
      expect(dismissRecommendation).toHaveBeenCalledWith("test-token", "rec-1");
    });
    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));

    // The dismiss already persisted, so the card stays hidden…
    await waitFor(() => expect(screen.queryByText("OK Computer")).toBeNull());
    // …and a throwing `router.refresh()` must not be misreported as a failed
    // dismiss: an error banner over a card that is (correctly) gone tells the
    // viewer their dismiss failed when the server recorded it.
    expect(screen.queryByRole("alert")).toBeNull();
    // The control is released either way, so a retry stays possible.
    expect(
      (screen.getByLabelText("Not for me: Blue Train") as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    expect(consoleErrorMock).toHaveBeenCalledWith(
      expect.stringContaining("router.refresh()"),
      refreshFailure,
    );
  });

  it("tracks in-flight dismisses per card, so dismissing a second card does not re-enable the first", async () => {
    // One resolver per id, so each card's request can be held in flight and
    // released independently.
    const resolvers = new Map<string, () => void>();
    vi.mocked(dismissRecommendation).mockImplementation(
      (_token, id) =>
        new Promise<void>((resolve) => {
          resolvers.set(id, resolve);
        }),
    );

    render(
      <Recommendations
        result={{ kind: "loaded", status: "ok", items: ITEMS }}
      />,
    );

    const first = screen.getByLabelText(
      "Not for me: OK Computer",
    ) as HTMLButtonElement;
    const second = screen.getByLabelText(
      "Not for me: Blue Train",
    ) as HTMLButtonElement;

    fireEvent.click(first);
    await waitFor(() =>
      expect(dismissRecommendation).toHaveBeenCalledWith("test-token", "rec-1"),
    );
    expect(first.disabled).toBe(true);

    // The first dismiss is still in flight when the user dismisses another
    // card. Tracking a single "pending id" would hand the pending flag over to
    // the second card and silently release the first.
    fireEvent.click(second);
    await waitFor(() =>
      expect(dismissRecommendation).toHaveBeenCalledWith("test-token", "rec-2"),
    );

    expect(second.disabled).toBe(true);
    expect(first.disabled).toBe(true);

    // …and the still-blocked first card cannot fire a second concurrent
    // dismiss for the same recommendation.
    fireEvent.click(first);
    expect(dismissRecommendation).toHaveBeenCalledTimes(2);

    // Releasing one request clears only that card's pending state.
    resolvers.get("rec-1")?.();
    await waitFor(() => expect(screen.queryByText("OK Computer")).toBeNull());
    expect(second.disabled).toBe(true);

    resolvers.get("rec-2")?.();
    await waitFor(() => expect(screen.queryByText("Blue Train")).toBeNull());
  });

  it.each([
    ["needs_preferences", /tell us what you like/i, "/onboarding"],
    [
      "no_candidates",
      /nothing in the catalog matches your taste yet/i,
      "/search",
    ],
    ["exhausted", /you've been through every recommendation/i, "/search"],
  ] as const)(
    "explains the `%s` empty state with its own copy and action",
    (status, copy, href) => {
      render(
        <Recommendations result={{ kind: "loaded", status, items: [] }} />,
      );

      const empty = screen.getByTestId("recommendations-empty");
      expect(empty.textContent).toMatch(copy);
      expect(empty.querySelector("a")?.getAttribute("href")).toBe(href);
    },
  );

  it("shows a load error with a retry, never the 'rate more albums' copy", () => {
    render(<Recommendations result={{ kind: "error" }} />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/couldn't load your recommendations/i);
    expect(alert.textContent).not.toMatch(/rate/i);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(refreshMock).toHaveBeenCalled();
  });

  it("shows the exhausted copy once the user dismisses the last card", async () => {
    const [only] = ITEMS as [Recommendation, ...Recommendation[]];
    render(
      <Recommendations
        result={{ kind: "loaded", status: "ok", items: [only] }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: `Not for me: ${only.album.title}` }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("recommendations-empty").textContent).toMatch(
        /you've been through every recommendation/i,
      ),
    );
  });
});
