import { Module } from "@nestjs/common";
import { CatalogImportController } from "./catalog-import.controller.js";
import { CatalogImportService } from "./catalog-import.service.js";
import { CatalogQueue } from "./catalog-queue.js";
import { SpotifyClient } from "./spotify.client.js";
import { SpotifyCheckpointStore } from "./spotify-checkpoint.store.js";
import { MusicBrainzClient } from "./musicbrainz.client.js";
import { MusicBrainzEnrichService } from "./musicbrainz-enrich.service.js";
import { ListenBrainzClient } from "./listenbrainz.client.js";
import { PopularitySyncService } from "./popularity-sync.service.js";
import { SearchModule } from "../search/search.module.js";

/**
 * Catalog-import module (PR5 Spotify bulk seed + PR6 MusicBrainz enrichment).
 * Wires the admin trigger endpoint plus the queue-agnostic cores (Spotify client
 * + import service, MusicBrainz client + enrich service, checkpoint store) and
 * the BullMQ producer.
 *
 * No BullMQ Worker is registered here: the API process only PRODUCES jobs. The
 * page/album/enrich workers run in the standalone `catalog-worker.ts` process,
 * and all infra connections (Redis, BullMQ queues) are opened lazily, so
 * importing this module into `AppModule` never touches Redis at boot.
 * `PrismaService` and `ConfigService` come from their global modules.
 *
 * Imports {@link SearchModule} (one-way: search never depends back on catalog)
 * so {@link CatalogImportService} and the catalog worker can enqueue search-sync
 * jobs — the Meilisearch write-through is chained onto each album upsert (PR7).
 */
@Module({
  imports: [SearchModule],
  controllers: [CatalogImportController],
  providers: [
    CatalogImportService,
    CatalogQueue,
    SpotifyClient,
    SpotifyCheckpointStore,
    MusicBrainzClient,
    MusicBrainzEnrichService,
    ListenBrainzClient,
    PopularitySyncService,
  ],
  exports: [
    CatalogImportService,
    CatalogQueue,
    MusicBrainzEnrichService,
    PopularitySyncService,
  ],
})
export class CatalogImportModule {}
