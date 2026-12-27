import { Controller, Get, Header, Param, UseGuards } from "@nestjs/common";
import type { ArtistDetail } from "@coda/types";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { OptionalClerkGuard } from "../auth/optional-clerk.guard.js";
import { Public } from "../auth/public.decorator.js";
import { ArtistsService } from "./artists.service.js";

/**
 * Artist page endpoint. Anonymous-readable (`@Public()`), with
 * `OptionalClerkGuard` resolving a signed-in viewer for the `viewer` block.
 * Unknown artist → 404; malformed id → 400.
 */
@Controller("artists")
export class ArtistsController {
  constructor(private readonly artists: ArtistsService) {}

  @Public()
  @UseGuards(OptionalClerkGuard)
  // The body varies with the Authorization header: never let a shared cache keep it.
  @Header("Cache-Control", "private, no-store")
  @Header("Vary", "Authorization")
  @Get(":id")
  getArtist(
    @CurrentUser("sub") clerkUserId: string | undefined,
    @Param("id") id: string,
  ): Promise<ArtistDetail> {
    return this.artists.getArtist(clerkUserId, id);
  }
}
