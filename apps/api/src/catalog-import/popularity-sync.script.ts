import "../load-env.js";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../app.module.js";
import { PopularitySyncService } from "./popularity-sync.service.js";

/**
 * Syncs album popularity from ListenBrainz on demand. Run with
 * `pnpm --filter @coda/api sync:popularity`, e.g. after enriching a new import.
 * The recommendation worker also runs it every night.
 */
async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    await app.get(PopularitySyncService).syncAll();
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  console.error("[sync:popularity] failed:", err);
  process.exit(1);
});
