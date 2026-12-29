import "../load-env.js";
import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../app.module.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { CatalogQueue } from "./catalog-queue.js";

/**
 * Re-queues MusicBrainz enrichment for every album still without an mbid. Run
 * with `pnpm --filter @coda/api retry:enrichment`, then `worker:catalog`.
 *
 * Failed jobs are replaced. Jobs still pending, and albums MusicBrainz already
 * answered "no match" for, are left as they are.
 */
async function main(): Promise<void> {
  const logger = new Logger("RetryEnrichment");
  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    const queue = app.get(CatalogQueue);
    const albums = await app.get(PrismaService).client.album.findMany({
      where: { mbid: null, spotifyId: { not: null } },
      select: { spotifyId: true },
    });
    for (const { spotifyId } of albums) {
      if (spotifyId) {
        await queue.enqueueEnrichment(spotifyId);
      }
    }
    logger.log(`Checked ${albums.length} album(s) without an mbid`);
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  console.error("[retry:enrichment] failed:", err);
  process.exit(1);
});
