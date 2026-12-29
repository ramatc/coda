import { Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { RecommendationStatus } from "@coda/db";
import type { CircleResponse } from "@coda/types";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { CircleService } from "./circle.service.js";
import {
  RecommendationsService,
  type RecommendationsResponse,
} from "./recommendations.service.js";

/**
 * Recommendations endpoints (PR11), behind the global {@link ClerkGuard}.
 *
 * - `GET /recommendations` → `{ status, items }`: the caller's own `ACTIVE`
 *   recommendations for `/home`, strongest first, plus why the list is empty
 *   when it is (heuristically generated from onboarding
 *   preferences + tracked taste weighted by popularity — no embeddings).
 * - `GET /recommendations/circle` → albums the people the caller follows rated
 *   highly and the caller has not engaged with.
 * - `POST /recommendations/:id/dismiss` → dismisses one recommendation so it is
 *   excluded from future generation runs.
 *
 * `@CurrentUser("sub")` yields the verified Clerk user id used to scope every
 * query to the caller alone.
 */
@Controller("recommendations")
export class RecommendationsController {
  constructor(
    private readonly recommendations: RecommendationsService,
    private readonly circle: CircleService,
  ) {}

  /** The caller's active recommendations, strongest score first. */
  @Get()
  getRecommendations(
    @CurrentUser("sub") clerkUserId: string,
  ): Promise<RecommendationsResponse> {
    return this.recommendations.getRecommendations(clerkUserId);
  }

  /** Albums recommended by the people the caller follows. */
  @Get("circle")
  getCircle(@CurrentUser("sub") clerkUserId: string): Promise<CircleResponse> {
    return this.circle.getCircle(clerkUserId);
  }

  /** Dismisses one of the caller's recommendations (excluded from future runs). */
  @Post(":id/dismiss")
  @HttpCode(200)
  dismiss(
    @CurrentUser("sub") clerkUserId: string,
    @Param("id") id: string,
  ): Promise<{ id: string; status: RecommendationStatus }> {
    return this.recommendations.dismiss(clerkUserId, id);
  }
}
