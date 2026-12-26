import "../load-env.js";
import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../app.module.js";
import {
  CONVERSION_WINDOW_DAYS,
  ProductEventsService,
} from "./product-events.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Prints the primary discovery metric: the share of recommendations that
 * turned into a logged listen within 14 days. Run with
 * `pnpm --filter @coda/api metrics:reco-conversion [days]` (default 30).
 *
 * The range ends 14 days ago, so every counted recommendation has had its
 * full window; it covers the `days` before that.
 */
async function main(): Promise<void> {
  const logger = new Logger("RecoConversion");
  const days = Number(process.argv[2] ?? 30);
  if (!Number.isInteger(days) || days <= 0) {
    throw new Error(
      `days must be a positive integer, got "${process.argv[2]}"`,
    );
  }
  const to = new Date(Date.now() - CONVERSION_WINDOW_DAYS * DAY_MS);
  const from = new Date(to.getTime() - days * DAY_MS);

  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    const result = await app
      .get(ProductEventsService)
      .recommendationListenConversion(from, to);
    const rate =
      result.rate === null ? "n/a" : `${(result.rate * 100).toFixed(1)}%`;
    logger.log(
      `${from.toISOString()} .. ${to.toISOString()}: ${result.listened}/${result.recommended} recommendations listened within ${CONVERSION_WINDOW_DAYS} days (${rate})`,
    );
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  console.error("[metrics:reco-conversion] failed:", err);
  process.exit(1);
});
