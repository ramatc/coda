import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { ProductEventsService } from "./product-events.service.js";

/**
 * `POST /events` (behind the global `ClerkGuard`): records a batch of the
 * caller's discovery events (`productEventsRequestSchema` in `@coda/types`).
 * There is deliberately no read endpoint — the metric is read by the
 * `metrics:reco-conversion` script, not exposed over HTTP.
 */
@Controller("events")
export class ProductEventsController {
  constructor(private readonly events: ProductEventsService) {}

  @Post()
  @HttpCode(202)
  record(
    @CurrentUser("sub") clerkUserId: string,
    @Body() body: unknown,
  ): Promise<{ recorded: number }> {
    return this.events.record(clerkUserId, body);
  }
}
