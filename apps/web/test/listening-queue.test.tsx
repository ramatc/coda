// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ListeningQueue } from "../app/home/listening-queue";
import {
  unmarkWantToListen,
  type WantToListenEntry,
} from "../lib/want-to-listen";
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

vi.mock("../lib/want-to-listen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/want-to-listen")>();
  return { ...actual, unmarkWantToListen: vi.fn() };
});

vi.mock("../lib/albums", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/albums")>();
  return { ...actual, markListened: vi.fn(), rateAlbum: vi.fn() };
});

function entry(n: number): WantToListenEntry {
  return {
    id: `w${n}`,
    albumId: `album-${n}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    album: {
      id: `album-${n}`,
      title: `Album ${n}`,
      coverUrl: null,
      primaryArtistName: `Artist ${n}`,
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  refreshMock.mockClear();
  vi.mocked(unmarkWantToListen).mockReset().mockResolvedValue(undefined);
  vi.mocked(markListened).mockReset().mockResolvedValue(undefined);
  vi.mocked(rateAlbum).mockReset().mockResolvedValue(undefined);
  vi.mocked(trackEvents).mockReset().mockResolvedValue(undefined);
});

describe("ListeningQueue", () => {
  it("renders nothing when the queue is empty", () => {
    const { container } = render(
      <ListeningQueue entries={[]} seeAllHref="/u/ana" />,
    );

    expect(container.innerHTML).toBe("");
  });

  it("shows the latest six saved albums, each linking to its detail page, plus See all", () => {
    const entries = [1, 2, 3, 4, 5, 6, 7].map(entry);
    render(<ListeningQueue entries={entries} seeAllHref="/u/ana" />);

    const section = screen.getByRole("region", { name: "Your queue" });
    expect(section.querySelectorAll("li")).toHaveLength(6);
    expect(screen.queryByText("Album 7")).toBeNull();
    expect(screen.getByText("Album 1").closest("a")?.getAttribute("href")).toBe(
      "/albums/album-1",
    );
    expect(
      screen.getByRole("link", { name: /see all/i }).getAttribute("href"),
    ).toBe("/u/ana");
  });

  it("removes an album optimistically and refreshes", async () => {
    render(<ListeningQueue entries={[entry(1), entry(2)]} seeAllHref="/u/a" />);

    fireEvent.click(screen.getByLabelText("Remove Album 1 from your queue"));

    expect(screen.queryByText("Album 1")).toBeNull();
    await waitFor(() =>
      expect(unmarkWantToListen).toHaveBeenCalledWith("test-token", "album-1"),
    );
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
  });

  it("records a listening_queue_removed event once a removal succeeds", async () => {
    render(<ListeningQueue entries={[entry(1)]} seeAllHref="/u/a" />);

    fireEvent.click(screen.getByLabelText("Remove Album 1 from your queue"));

    await waitFor(() =>
      expect(trackEvents).toHaveBeenCalledWith("test-token", [
        { type: "listening_queue_removed", albumId: "album-1" },
      ]),
    );
  });

  it("brings the album back and shows the error when removing fails", async () => {
    vi.mocked(unmarkWantToListen).mockRejectedValueOnce(
      new Error("Could not remove this album from your want-to-listen list."),
    );
    render(<ListeningQueue entries={[entry(1)]} seeAllHref="/u/a" />);

    fireEvent.click(screen.getByLabelText("Remove Album 1 from your queue"));

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not remove/i,
    );
    expect(screen.getByText("Album 1")).toBeDefined();
  });

  it("logs a listen, offers an optional rating, then leaves the queue", async () => {
    render(<ListeningQueue entries={[entry(1)]} seeAllHref="/u/a" />);

    fireEvent.click(screen.getByLabelText("Mark Album 1 as listened"));
    fireEvent.click(await screen.findByLabelText("Rate 9 out of 10"));

    await waitFor(() =>
      expect(rateAlbum).toHaveBeenCalledWith("test-token", "album-1", 9),
    );
    expect(markListened).toHaveBeenCalledWith("test-token", "album-1");
    await waitFor(() => expect(screen.queryByText("Album 1")).toBeNull());
  });

  it("keeps the rating prompt open when a refresh drops the just-listened album", async () => {
    const { rerender } = render(
      <ListeningQueue entries={[entry(1), entry(2)]} seeAllHref="/u/a" />,
    );
    fireEvent.click(screen.getByLabelText("Mark Album 1 as listened"));
    await screen.findByText("Logged. Rate it?");

    rerender(<ListeningQueue entries={[entry(2)]} seeAllHref="/u/a" />);

    expect(screen.getByText("Album 1")).toBeDefined();
    expect(screen.getByText("Logged. Rate it?")).toBeDefined();
  });

  it("lets the user skip the rating after logging a listen", async () => {
    render(<ListeningQueue entries={[entry(1)]} seeAllHref="/u/a" />);

    fireEvent.click(screen.getByLabelText("Mark Album 1 as listened"));
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));

    expect(screen.queryByText("Album 1")).toBeNull();
    expect(rateAlbum).not.toHaveBeenCalled();
  });
});
