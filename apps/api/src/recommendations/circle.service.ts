import { Injectable } from "@nestjs/common";
import { RecommendationStatus } from "@coda/db";
import type { CircleItem, CircleResponse } from "@coda/types";
import { PrismaService } from "../prisma/prisma.service.js";
import { CIRCLE_LIMIT, CIRCLE_MIN_SCORE } from "./recommendations.constants.js";

/**
 * From Your Circle: albums the people the caller follows rated highly and the
 * caller has not engaged with. Computed on read rather than precomputed, so a
 * follow, an unfollow or a new rating shows up on the next page load.
 */
@Injectable()
export class CircleService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Ranked by how many followed users agree, then by their average score. A
   * caller who is not synced yet gets an empty list, like the other reads.
   */
  async getCircle(clerkUserId: string): Promise<CircleResponse> {
    const caller = await this.prisma.client.user.findUnique({
      where: { clerkUserId },
      select: { id: true },
    });
    if (!caller) {
      return { items: [] };
    }

    const byCaller = { none: { userId: caller.id } };
    const fromCircle = {
      score: { gte: CIRCLE_MIN_SCORE },
      user: {
        followers: { some: { followerId: caller.id } },
        // The card names the recommender, so a profile is required.
        profile: { isNot: null },
      },
    };
    const ranked = await this.prisma.client.rating.groupBy({
      by: ["albumId"],
      where: {
        ...fromCircle,
        album: {
          listens: byCaller,
          ratings: byCaller,
          wantToListen: byCaller,
          userFavorites: byCaller,
          recommendations: {
            none: {
              userId: caller.id,
              status: RecommendationStatus.DISMISSED,
            },
          },
        },
      },
      _count: { albumId: true },
      orderBy: [
        { _count: { albumId: "desc" } },
        { _avg: { score: "desc" } },
        { albumId: "asc" },
      ],
      take: CIRCLE_LIMIT,
    });
    if (ranked.length === 0) {
      return { items: [] };
    }

    const albums = await this.prisma.client.album.findMany({
      where: { id: { in: ranked.map((row) => row.albumId) } },
      select: {
        id: true,
        title: true,
        coverUrl: true,
        releaseDate: true,
        primaryArtist: { select: { id: true, name: true } },
        ratings: {
          where: fromCircle,
          orderBy: [{ score: "desc" }, { createdAt: "desc" }],
          take: 1,
          select: {
            score: true,
            user: {
              select: {
                profile: { select: { username: true, displayName: true } },
              },
            },
          },
        },
      },
    });
    const byId = new Map(albums.map((album) => [album.id, album]));

    const items = ranked.flatMap((row): CircleItem[] => {
      const album = byId.get(row.albumId);
      const top = album?.ratings[0];
      // Either can vanish between the two queries (rating deleted, unfollow).
      if (!album || !top?.user.profile) {
        return [];
      }
      return [
        {
          album: {
            id: album.id,
            title: album.title,
            coverUrl: album.coverUrl,
            releaseYear: album.releaseDate?.getUTCFullYear() ?? null,
            primaryArtistId: album.primaryArtist.id,
            primaryArtistName: album.primaryArtist.name,
          },
          recommenderCount: row._count.albumId,
          recommender: {
            username: top.user.profile.username,
            displayName: top.user.profile.displayName,
            score: top.score,
          },
        },
      ];
    });
    return { items };
  }
}
