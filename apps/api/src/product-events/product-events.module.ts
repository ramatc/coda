import { Module } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { ProductEventsController } from "./product-events.controller.js";
import { ProductEventsService } from "./product-events.service.js";

/**
 * Product events module (Sprint 1, 1.6): ids-only discovery analytics stored
 * in Postgres (`product_events`). `PrismaService` comes from the global
 * PrismaModule.
 */
@Module({
  controllers: [ProductEventsController],
  providers: [
    {
      provide: ProductEventsService,
      useFactory: (prisma: PrismaService) => new ProductEventsService(prisma),
      inject: [PrismaService],
    },
  ],
  exports: [ProductEventsService],
})
export class ProductEventsModule {}
