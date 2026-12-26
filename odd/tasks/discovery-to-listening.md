# Discovery to Listening (Sprint 1)

Objective: connect recommendations, Want to Listen and the diary. Branch `feat/discovery-to-listening`. Delivery: ask-on-risk, one PR per task. Runner: vitest (`pnpm --filter @coda/api exec vitest run`).

## Specs

- S1 (1.4) "Ese contenido debe dejar de aparecer entre los descubrimientos pendientes inmediatamente después de confirmar la operación." — for listen, rating, want-to-listen save, dismiss. Read-time exclusion in `GET /recommendations`.
- S2 (1.2) "Los álbumes guardados en Want to Listen deben dejar de ocupar espacios de descubrimiento nuevo." — generation excludes WTL albums.
- S3 (1.2/1.4) "Eliminarlo de Want to Listen debe permitir que vuelva a ser elegible para futuras recomendaciones, siempre que no exista otra exclusión." Inverse ops (delete listen, delete rating, unmark WTL) and WTL mark enqueue a debounced regeneration, best-effort.
- S4 (1.5) Differentiate needs-preferences / generating / server error / no candidates / exhausted. Pending.
- S5 (1.1) Card actions Want to Listen, Mark as Listened, Dismiss, detail link; undo. Pending product decisions (copy, rating on listen).
- S6 (1.3) Home listening queue section. Pending.
- S7 (1.6) Product events + 14-day attribution. Pending scope decision.

## Tasks

- T1 S1-S3 — inline — done (see Log L2)
- T2 S4 — inline — done (see Log L4)
- T3 S5 — inline — done (see Log L6)
- T4 S6 — inline — done (see Log L7)
- T5 S7 — inline — done (see Log L9)

## Log

- L1 (2026-12-26) User request: "CODA — PRODUCT EVOLUTION & MUSIC DISCOVERY" brief, Sprint 1 only; plan approved with "Start the plan". Open decisions from plan §11 unanswered; started with T1, which depends on none of them.
- L2 (2026-12-26) T1: readActive filters listens/ratings/wantToListen/userFavorites by caller (NOT EXISTS); generation excludes WTL; WTL mark/unmark, deleteListen, deleteRating enqueue debounced regen (best-effort). RED observed for 9 new cases, GREEN after. API suite: 736 pass, 1 fail `reviews.e2e.spec.ts` "creates a comment" timeout — also fails on base (pre-existing). Typecheck + lint green. Not run: postgres integration spec for the relation filter. Risk: none.
- L3 (2026-12-26) User approved card copy: "Save" / "Listened" / "Not for me", toast "Saved to your queue · Undo". UI copy stays English.
- L4 (2026-12-26) T2: `GET /recommendations` now returns `{ status, items }` (contract in `@coda/types`: ok | needs_preferences | no_candidates | exhausted); generation reports `outcome` (one extra `album.count` only on the empty path). Web `fetchRecommendations` returns `{ kind: "loaded", ... } | { kind: "error" }` (zod-validated); island renders per-status empty copy + action and a retryable error. "generating" dropped: the cold read generates synchronously, so it never reaches the UI. RED observed (18 api, 15 web), GREEN after. Web 680 pass; api 746 pass + same pre-existing reviews.e2e timeout; typecheck/lint/build green. Risk: none (only consumer updated in the same commit).
- L5 (2026-12-26) User decision: "Se ofrece valorara el disco en ese momento, pero no es obligatorio, al igual que en letterboxd".
- L6 (2026-12-26) T3: card actions Save (primary, optimistic + 5 s Undo notice, 409 treated as saved, rollback on error), Listened (logs listen then optional RatingScale + Skip), Not for me (dismiss). Reuses `markWantToListen`/`unmarkWantToListen`, `markListened`/`rateAlbum`, `buttonVariants`, lucide icons. RED 13, GREEN; web 688 pass; typecheck/lint/build green. Not done: browser check at 390/768/1440 and keyboard pass in a real browser. Risk: none.
- L7 (2026-12-26) T4: "Your queue" strip under For your ears (`ListeningQueue`): latest 6 saved albums (covers link to detail), Listened (+ optional rating via shared `RateAfterListen`), Remove (optimistic, rollback), "See all" -> `/u/{username}`; hidden when empty. No API change: `fetchViewerProfile` + public auto-resolved WTL endpoint. RED 7, GREEN; web 696 pass; typecheck/lint/build green. Not done: real-browser check. Risk: none.
- L8 (2026-12-26) User: T5 "Ahora". Written: `ProductEvent` model + hand-written migration `20261226000000_product_events` (additive), `POST /events` (zod contract in @coda/types, ids only, server time, dedup unique (user,type,album,day) + skipDuplicates), `recommendationListenConversion` raw SQL + `metrics:reco-conversion` script, web `trackEvents` (best-effort, keepalive, batches of 50) wired into both islands. Web tests green (RED observed). Blocked: DB-backup hook refuses any prisma command while Docker Desktop is down, so `prisma generate`/`validate`, the api unit spec and the postgres spec have not run.
- L9 (2026-12-26) Docker up. `prisma validate` + `generate` ok; migration applied to `coda_scratch` (never `coda`); `prisma migrate diff` scratch vs schema: no difference. `product-events.postgres.spec.ts` 3/3 on coda_scratch (14-day window, first-impression attribution, other-user isolation, concurrent dedup). Full `pnpm turbo lint typecheck build test`: 21/21 green (reviews.e2e timeout did not reproduce: flaky). Risk: item 1 (new migration, additive table only).
- L10 (2026-12-26) Independent verifier (item 1): migration, metric SQL and `record` PASS. Fixed in one batch: F1 rating prompt lost when another action refreshes (both islands keep prompting items locally; RED+GREEN); F2 stale `tracking.service.ts` comment (the T1 edit had not matched); P1 (pre-existing) upsert could resurrect a concurrent dismissal: `WHERE status <> DISMISSED` guard, postgres probe fails without it and passes with it; `.catch` on fire-and-forget getToken. Added probes: ms window bounds, pre-range first impression, real `readActive` relation filters. Postgres specs 7/7 on coda_scratch; turbo lint/typecheck/build/test 21/21. Not fixed (notes): event albumId has no FK/existence check and no rate limit; 5-min regen debounce delays re-eligibility.
