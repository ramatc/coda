import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  LISTENBRAINZ_BASE_URL_ENV,
  MUSICBRAINZ_USER_AGENT_ENV,
} from "./catalog-import.constants.js";

const DEFAULT_BASE_URL = "https://api.listenbrainz.org";

/** Upper bound on one request, so a hung connection cannot stall the sync. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Wait after a 429 that does not say when the rate-limit window resets. */
const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 10;

/** One entry of ListenBrainz's release-group popularity response. */
interface ReleaseGroupPopularity {
  release_group_mbid: string;
  /** Unique listeners; `null` when ListenBrainz has no data for the album. */
  total_user_count: number | null;
}

/**
 * Client for ListenBrainz's public popularity API. It is keyed by MusicBrainz
 * release-group mbid, which is what `Album.mbid` stores. Both projects belong
 * to MetaBrainz, so it identifies itself with the same User-Agent.
 */
@Injectable()
export class ListenBrainzClient {
  private readonly baseUrl: string;

  constructor(private readonly config: ConfigService) {
    // `||`, not `??`: a blank line in `.env` arrives as an empty string.
    this.baseUrl =
      config.get<string>(LISTENBRAINZ_BASE_URL_ENV) || DEFAULT_BASE_URL;
  }

  /**
   * Unique listeners per mbid. Albums without data are absent from the map.
   * Waits out the rate limit once before giving up.
   */
  async getListenerCounts(mbids: string[]): Promise<Map<string, number>> {
    if (mbids.length === 0) {
      return new Map();
    }
    const userAgent = this.config.get<string>(MUSICBRAINZ_USER_AGENT_ENV);
    if (!userAgent) {
      throw new Error(
        `ListenBrainz popularity is not configured (${MUSICBRAINZ_USER_AGENT_ENV}).`,
      );
    }

    let response = await this.post(mbids, userAgent);
    if (response.status === 429) {
      const waitSeconds =
        Number(response.headers.get("x-ratelimit-reset-in")) ||
        DEFAULT_RATE_LIMIT_WAIT_SECONDS;
      await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
      response = await this.post(mbids, userAgent);
    }
    if (!response.ok) {
      throw new Error(
        `ListenBrainz popularity request failed: ${response.status} ${response.statusText}`,
      );
    }

    const body = (await response.json()) as ReleaseGroupPopularity[];
    const counts = new Map<string, number>();
    for (const entry of body) {
      if (entry.total_user_count !== null) {
        counts.set(entry.release_group_mbid, entry.total_user_count);
      }
    }
    return counts;
  }

  private post(mbids: string[], userAgent: string): Promise<Response> {
    return fetch(
      new URL("/1/popularity/release-group", this.baseUrl).toString(),
      {
        method: "POST",
        headers: {
          "user-agent": userAgent,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ release_group_mbids: mbids }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
  }
}
