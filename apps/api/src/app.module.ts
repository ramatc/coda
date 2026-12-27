import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaModule } from "./prisma/prisma.module.js";
import { HealthModule } from "./health/health.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { ProfileModule } from "./profile/profile.module.js";
import { OnboardingModule } from "./onboarding/onboarding.module.js";
import { CatalogImportModule } from "./catalog-import/catalog-import.module.js";
import { SearchModule } from "./search/search.module.js";
import { TrackingModule } from "./tracking/tracking.module.js";
import { ActivityModule } from "./activity/activity.module.js";
import { RecommendationsModule } from "./recommendations/recommendations.module.js";
import { SocialModule } from "./social/social.module.js";
import { ListsModule } from "./lists/lists.module.js";
import { WantToListenModule } from "./want-to-listen/want-to-listen.module.js";
import { ProductEventsModule } from "./product-events/product-events.module.js";
import { ReviewsModule } from "./reviews/reviews.module.js";
import { NotificationsModule } from "./notifications/notifications.module.js";
import { SitemapModule } from "./sitemap/sitemap.module.js";
import { ArtistsModule } from "./artists/artists.module.js";

/**
 * Root module for the Coda API. Fase 1 wires the global PrismaModule (first real
 * `@coda/db` injection) alongside configuration, the health check, the auth
 * layer (global Clerk JWT guard + webhook user sync), the profile module
 * (profile edit + R2 avatar upload), the onboarding module (preference capture +
 * gate), the catalog-import module (Spotify bulk seed — admin trigger + BullMQ
 * producer), the search module (Meilisearch sync + `GET /search`), the tracking
 * module (listen/rating/review + delete paths), the activity module (the
 * personal `GET /me/activity` stream), and the recommendations module (heuristic
 * `Recommendation` generation + `GET /recommendations` / dismiss for `/home`).
 * Fase 1 wired all 11 MVP capability modules; Fase 2 slice 1 adds the social
 * module (follow/unfollow + follower/following counts on a profile). Fase 2
 * slice 2 adds the lists module (curated-list CRUD + profile Lists section) and
 * the want-to-listen module (manual backlog + read-time auto-resolve). Fase 2
 * slice 3 adds the reviews module (review detail + likes/comments), which owns
 * the app's ONLY anonymously-readable route (`GET /reviews/:id`). Fase 2 slice 4
 * adds the notifications module (in-app notification read surface, and the
 * `notifyFollow`/`notifyComment` helpers the social and reviews modules call) —
 * every one of its routes is private to its recipient and stays behind the
 * global `ClerkGuard`. Fase 2 slice 5 adds the sitemap module (the public
 * `GET /sitemap` feed behind the web app's `sitemap.xml`).
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Read the repo-root .env when running from apps/api (dev/start).
      envFilePath: ["../../.env"],
    }),
    PrismaModule,
    AuthModule,
    ProfileModule,
    OnboardingModule,
    CatalogImportModule,
    SearchModule,
    TrackingModule,
    ArtistsModule,
    ActivityModule,
    RecommendationsModule,
    SocialModule,
    ListsModule,
    WantToListenModule,
    ProductEventsModule,
    ReviewsModule,
    NotificationsModule,
    SitemapModule,
    HealthModule,
  ],
})
export class AppModule {}
