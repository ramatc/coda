import { Module } from "@nestjs/common";
import { ArtistsController } from "./artists.controller.js";
import { ArtistsService } from "./artists.service.js";

/** Artist page read side (Sprint 2). `PrismaService` comes from the global PrismaModule. */
@Module({
  controllers: [ArtistsController],
  providers: [ArtistsService],
})
export class ArtistsModule {}
