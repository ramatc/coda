import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { SearchQueue } from "../search/search-queue.js";
import { POPULARITY_BATCH_SIZE } from "./catalog-import.constants.js";
import { ListenBrainzClient } from "./listenbrainz.client.js";

export interface PopularitySyncResult {
  /** Albums with an mbid that were looked up. */
  checked: number;
  /** Albums whose stored score changed. */
  updated: number;
}

/**
 * Fills `Album.popularityScore` with each album's unique ListenBrainz listeners.
 * Listeners rather than plays, so a few heavy listeners cannot inflate an album.
 *
 * Safe to re-run: only changed scores are written. Albums not yet matched to
 * MusicBrainz (no `mbid`) are skipped, and an album ListenBrainz has no data for
 * keeps its current score.
 */
@Injectable()
export class PopularitySyncService {
  private readonly logger = new Logger(PopularitySyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly listenbrainz: ListenBrainzClient,
    private readonly searchQueue: SearchQueue,
  ) {}

  async syncAll(): Promise<PopularitySyncResult> {
    let cursor: string | undefined;
    let checked = 0;
    let updated = 0;
    let searchAvailable = true;

    for (;;) {
      const albums = await this.prisma.client.album.findMany({
        where: { mbid: { not: null } },
        select: {
          id: true,
          mbid: true,
          spotifyId: true,
          popularityScore: true,
        },
        orderBy: { id: "asc" },
        take: POPULARITY_BATCH_SIZE,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      });
      if (albums.length === 0) {
        break;
      }

      const counts = await this.listenbrainz.getListenerCounts(
        albums.flatMap((album) => (album.mbid ? [album.mbid] : [])),
      );
      for (const album of albums) {
        const score = album.mbid ? counts.get(album.mbid) : undefined;
        if (score === undefined || score === album.popularityScore) {
          continue;
        }
        // `updateMany`, so an album deleted meanwhile is a no-op, not an error.
        const { count } = await this.prisma.client.album.updateMany({
          where: { id: album.id },
          data: { popularityScore: score },
        });
        updated += count;
        if (count > 0 && album.spotifyId && searchAvailable) {
          searchAvailable = await this.refreshSearch(album.spotifyId);
        }
      }

      checked += albums.length;
      cursor = albums[albums.length - 1]!.id;
      if (albums.length < POPULARITY_BATCH_SIZE) {
        break;
      }
    }

    this.logger.log(
      `Popularity sync complete: ${updated} of ${checked} album(s) updated`,
    );
    return { checked, updated };
  }

  /**
   * Queues the album's search document for a refresh. Returns `false` when the
   * queue is unreachable, so the caller stops trying: every further attempt
   * would wait for its own timeout.
   */
  private async refreshSearch(spotifyId: string): Promise<boolean> {
    try {
      await this.searchQueue.enqueueAlbumSync(spotifyId);
      return true;
    } catch (err) {
      this.logger.warn(
        `Search queue unavailable, run reindex:search once it is back: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }
}
