// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";

let token: string | null = "test-token";
const notFound = vi.fn(() => {
  throw new Error("NEXT_NOT_FOUND");
});
const redirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
const fetchOnboardingStatus = vi.fn();
const resolveOnboardingRedirect = vi.fn();

vi.mock("@clerk/nextjs/server", () => ({
  auth: () => Promise.resolve({ getToken: () => Promise.resolve(token) }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => notFound(),
  redirect: (url: string) => redirect(url),
}));
vi.mock("@clerk/nextjs", () => ({
  SignInButton: ({
    children,
    forceRedirectUrl,
  }: {
    children: ReactNode;
    forceRedirectUrl?: string;
  }) => (
    <span
      data-testid="clerk-sign-in-button"
      data-force-redirect-url={forceRedirectUrl}
    >
      {children}
    </span>
  ),
}));
vi.mock("../lib/onboarding", () => ({
  fetchOnboardingStatus: () => fetchOnboardingStatus(),
  resolveOnboardingRedirect: (...args: unknown[]) =>
    resolveOnboardingRedirect(...args),
}));
vi.mock("../app/artists/[id]/artist-discography", () => ({
  ArtistDiscography: ({ signedIn }: { signedIn: boolean }) => (
    <div data-testid="discography" data-signed-in={String(signedIn)} />
  ),
}));
vi.mock("../app/_shell/app-shell", () => ({
  AppShell: ({ children }: { children: ReactNode }) =>
    Promise.resolve(<div data-testid="app-shell">{children}</div>),
}));

const { default: ArtistPage, generateMetadata } =
  await import("../app/artists/[id]/page");

const ARTIST_ID = "22222222-2222-4222-8222-222222222222";
const ARTIST = {
  id: ARTIST_ID,
  name: "Travis Scott",
  imageUrl: null,
  genres: [{ slug: "rap", name: "Rap" }],
  albumCount: 2,
  coverMosaic: ["https://c/1.jpg"],
  topRated: [],
  featuredReviews: [],
  viewer: null,
};

const ALBUMS = {
  items: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      title: "Rodeo",
      coverUrl: null,
      releaseYear: 2015,
      average: null,
      ratingCount: 0,
      viewer: null,
    },
  ],
  total: 1,
  nextCursor: null,
  popularityAvailable: false,
};

function mockFetch(status = 200) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((url) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            status !== 200
              ? {}
              : String(url).includes("/albums?")
                ? ALBUMS
                : ARTIST,
          ),
          { status },
        ),
      ),
    );
}
const authOf = (mock: ReturnType<typeof mockFetch>) =>
  ((mock.mock.calls[0]?.[1] as RequestInit).headers as Record<string, string>)
    .Authorization;
const renderPage = async () =>
  render(await ArtistPage({ params: Promise.resolve({ id: ARTIST_ID }) }));

beforeEach(() => {
  token = "test-token";
  notFound.mockClear();
  redirect.mockClear();
  fetchOnboardingStatus.mockClear().mockResolvedValue({ complete: true });
  resolveOnboardingRedirect.mockClear().mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ArtistPage", () => {
  it("signed in: gates onboarding, reads with the token, renders in the shell", async () => {
    const fetchMock = mockFetch();
    await renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Travis Scott" }),
    ).toBeTruthy();
    expect(screen.getByTestId("app-shell")).toBeTruthy();
    expect(screen.queryByTestId("clerk-sign-in-button")).toBeNull();
    expect(authOf(fetchMock)).toBe("Bearer test-token");
    expect(String(fetchMock.mock.calls[1]![0])).toMatch(
      /\/albums\?sort=newest&filter=all$/,
    );
    expect(screen.getByTestId("discography").dataset.signedIn).toBe("true");
  });

  it("signed in: bounces a half-onboarded viewer", async () => {
    mockFetch();
    resolveOnboardingRedirect.mockReturnValue("/onboarding");
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/onboarding");
  });

  it("anonymous: no gate, no shell, no token, sign-in returns here", async () => {
    token = null;
    const fetchMock = mockFetch();
    await renderPage();
    expect(fetchOnboardingStatus).not.toHaveBeenCalled();
    expect(screen.queryByTestId("app-shell")).toBeNull();
    expect(authOf(fetchMock)).toBeUndefined();
    expect(
      screen
        .getByTestId("clerk-sign-in-button")
        .getAttribute("data-force-redirect-url"),
    ).toBe(`/artists/${ARTIST_ID}`);
    expect(screen.getByTestId("discography").dataset.signedIn).toBe("false");
  });

  it.each([null, "test-token"])(
    "404s an unknown artist (token %s)",
    async (t) => {
      token = t;
      mockFetch(404);
      await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    },
  );

  it("builds anonymous metadata with canonical URL and Open Graph", async () => {
    const fetchMock = mockFetch();
    const meta = await generateMetadata({
      params: Promise.resolve({ id: ARTIST_ID }),
    });
    expect(authOf(fetchMock)).toBeUndefined();
    expect(meta).toMatchObject({
      title: "Travis Scott",
      alternates: { canonical: `/artists/${ARTIST_ID}` },
      openGraph: { type: "profile", images: ["https://c/1.jpg"] },
    });
    expect(meta.description).toBe(
      "Travis Scott — Rap. 2 albums on Coda. Explore the discography, ratings and reviews.",
    );
  });

  it("falls back to default metadata for an unknown artist", async () => {
    mockFetch(404);
    expect(
      await generateMetadata({ params: Promise.resolve({ id: ARTIST_ID }) }),
    ).toEqual({});
  });

  it("reads the discography view from the URL for a signed-in viewer", async () => {
    const fetchMock = mockFetch();
    render(
      await ArtistPage({
        params: Promise.resolve({ id: ARTIST_ID }),
        searchParams: Promise.resolve({ sort: "oldest", filter: "unheard" }),
      }),
    );
    expect(String(fetchMock.mock.calls[1]![0])).toMatch(
      /\/albums\?sort=oldest&filter=unheard$/,
    );
  });

  it("ignores personal filters and invalid values for anonymous visitors", async () => {
    token = null;
    const fetchMock = mockFetch();
    render(
      await ArtistPage({
        params: Promise.resolve({ id: ARTIST_ID }),
        searchParams: Promise.resolve({ sort: "loudest", filter: "saved" }),
      }),
    );
    expect(String(fetchMock.mock.calls[1]![0])).toMatch(
      /\/albums\?sort=newest&filter=all$/,
    );
  });
});
