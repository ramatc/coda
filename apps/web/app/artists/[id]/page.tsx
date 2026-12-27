import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import {
  artistAlbumFilterSchema,
  artistAlbumSortSchema,
  type ArtistDetail,
} from "@coda/types";
import {
  ARTIST_NOT_FOUND,
  fetchArtistAlbums,
  fetchArtistDetail,
} from "../../../lib/artists";
import {
  fetchOnboardingStatus,
  resolveOnboardingRedirect,
} from "../../../lib/onboarding";
import { AppShell } from "../../_shell/app-shell";
import { SignInPrompt } from "../../_shell/sign-in-prompt";
import { ArtistView } from "./artist-view";
import { ArtistDiscography } from "./artist-discography";

interface ArtistPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

/** The discography view from `?sort=&filter=`; personal filters need a session. */
async function readView(props: ArtistPageProps, signedIn: boolean) {
  const query = (await props.searchParams) ?? {};
  const sort = artistAlbumSortSchema.catch("newest").parse(query.sort);
  const filter = signedIn
    ? artistAlbumFilterSchema.catch("all").parse(query.filter)
    : "all";
  return { sort, filter };
}

/** One-sentence search snippet built only from catalog data. */
function artistDescription(artist: ArtistDetail): string {
  const genres = artist.genres.map((g) => g.name).join(", ");
  const albums =
    artist.albumCount > 0
      ? ` ${artist.albumCount} ${artist.albumCount === 1 ? "album" : "albums"} on Coda.`
      : "";
  return `${artist.name}${genres ? ` — ${genres}` : ""}.${albums} Explore the discography, ratings and reviews.`;
}

/**
 * Metadata for the public artist page. Always read ANONYMOUSLY so it never
 * carries one viewer's state; an unknown artist or an API failure falls back
 * to the site defaults (the page itself renders the 404 or error boundary).
 */
export async function generateMetadata({
  params,
}: ArtistPageProps): Promise<Metadata> {
  const { id } = await params;
  let artist: Awaited<ReturnType<typeof fetchArtistDetail>>;
  try {
    artist = await fetchArtistDetail(null, id);
  } catch {
    return {};
  }
  if (artist === ARTIST_NOT_FOUND) return {};

  const description = artistDescription(artist);
  const canonical = `/artists/${artist.id}`;
  const image = artist.imageUrl ?? artist.coverMosaic[0];
  return {
    title: artist.name,
    description,
    alternates: { canonical },
    openGraph: {
      title: artist.name,
      description,
      url: canonical,
      type: "profile",
      images: image ? [image] : undefined,
    },
  };
}

/**
 * Artist page at `/artists/[id]` (server component). PUBLIC: absent from
 * `protectedRoutePatterns`. Signed in → onboarding gate, read with the
 * viewer's token, render inside {@link AppShell}. Anonymous → no gate, no
 * shell, a sign-in prompt that returns here. Unknown artist → 404.
 */
export default async function ArtistPage(props: ArtistPageProps) {
  const { id } = await props.params;
  const { getToken } = await auth();
  const token = await getToken();
  const artistPath = `/artists/${id}`;

  if (token === null) {
    const artist = await fetchArtistDetail(null, id);
    if (artist === ARTIST_NOT_FOUND) notFound();
    const view = await readView(props, false);
    const albums = await fetchArtistAlbums(null, artist.id, view);
    return (
      <ArtistView
        artist={artist}
        headerAction={
          <SignInPrompt
            returnTo={artistPath}
            label="Sign in to track this artist"
          />
        }
      >
        <ArtistDiscography
          artistId={artist.id}
          signedIn={false}
          initialPage={albums}
          initialSort={view.sort}
        />
      </ArtistView>
    );
  }

  const status = await fetchOnboardingStatus(token);
  const redirectTo = resolveOnboardingRedirect(status, artistPath);
  if (redirectTo) redirect(redirectTo);

  const artist = await fetchArtistDetail(token, id);
  if (artist === ARTIST_NOT_FOUND) notFound();
  const view = await readView(props, true);
  const albums = await fetchArtistAlbums(token, artist.id, view);

  // Called as a plain async function rather than JSX: see `app/home/page.tsx`.
  return await AppShell({
    children: (
      <ArtistView artist={artist}>
        <ArtistDiscography
          artistId={artist.id}
          signedIn
          initialPage={albums}
          initialSort={view.sort}
          initialFilter={view.filter}
        />
      </ArtistView>
    ),
  });
}
