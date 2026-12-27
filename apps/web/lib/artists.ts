import {
  artistAlbumsPageSchema,
  artistDetailSchema,
  type ArtistAlbumFilter,
  type ArtistAlbumSort,
  type ArtistAlbumsPage,
  type ArtistDetail,
} from "@coda/types";
import { getApiBaseUrl, optionalAuthHeaders } from "./api-client";

/** Sentinel for an unknown or malformed artist id (the page renders a 404). */
export const ARTIST_NOT_FOUND = Symbol("artist-not-found");

/**
 * Fetches the artist page payload. Anonymous visitors send no Authorization
 * header and get `viewer: null`. `no-store` keeps a signed-in response out of
 * every Next.js cache, so personal data is never served to someone else.
 */
export async function fetchArtistDetail(
  token: string | null,
  id: string,
): Promise<ArtistDetail | typeof ARTIST_NOT_FOUND> {
  const response = await fetch(
    `${getApiBaseUrl()}/artists/${encodeURIComponent(id)}`,
    { headers: optionalAuthHeaders(token), cache: "no-store" },
  );
  if (response.status === 404 || response.status === 400) {
    return ARTIST_NOT_FOUND;
  }
  if (!response.ok) {
    throw new Error(`Failed to load artist (${response.status})`);
  }
  return artistDetailSchema.parse(await response.json());
}

export interface ArtistAlbumsRequest {
  sort: ArtistAlbumSort;
  filter: ArtistAlbumFilter;
  cursor?: string | null;
}

/** One discography page; used by the client island with the viewer's token. */
export async function fetchArtistAlbums(
  token: string | null,
  id: string,
  { sort, filter, cursor }: ArtistAlbumsRequest,
  signal?: AbortSignal,
): Promise<ArtistAlbumsPage> {
  const params = new URLSearchParams({ sort, filter });
  if (cursor) params.set("cursor", cursor);
  const response = await fetch(
    `${getApiBaseUrl()}/artists/${encodeURIComponent(id)}/albums?${params}`,
    { headers: optionalAuthHeaders(token), cache: "no-store", signal },
  );
  if (!response.ok) {
    throw new Error(`Failed to load discography (${response.status})`);
  }
  return artistAlbumsPageSchema.parse(await response.json());
}
