# Recommendations V2 (Sprint 3)

Objective: more diverse, less popularity-bound recommendations that learn from negative signals. Branch `feat/recommendations-v2`. Delivery: ask-on-risk. Runner: vitest.

## Specs (block 1; from `docs/product-evolution-roadmap.md`)

- S1 "max two albums per artist in the top ten when diversity allows".
- S2 "~20% exploration candidates with enough catalog"; "reduce popularity bias; diversify candidate sources".
- S3 "negative signals (low ratings, dismissals)".
- S4 "explanations backed by verifiable data; exclude listened, saved and dismissed; works without social data"; good cold start.
- Out of scope for block 1: followed users' ratings, taste affinity, "From Your Circle", "Similar Tastes", new home surfaces, offline metrics.

Assumptions: low rating = 4 or less; an explicit genre choice is never erased by negative signals; a favored artist is never penalized.

## Specs (block 2)

- S5 "Una sección propia en `/home`, separada de "For your ears", que no se muestra si no hay nada que recomendar."
- S6 "Entran álbumes con **8 o más** de alguien que seguís, ordenados por cuántos seguidos coinciden y después por promedio."
- S7 "Quedan afuera los que ya escuchaste, puntuaste, guardaste o descartaste."
- S8 "Cada tarjeta dice quién lo recomienda y su puntaje."
- S9 "Se calcula al abrir la página, así que seguir o dejar de seguir a alguien se refleja enseguida."
- Out of scope for block 2: Similar Tastes, until there are real users to compare.

## Tasks

- T1 S1,S2,S4 — artist cap + exploration sample, applied on generation and on read — inline — done, a6a05b3 (see L2)
- T2 S3 — negative taste signals; dismiss enqueues the debounced regeneration — inline — done (see L3)
- T3 S5-S9 — From Your Circle: `GET /recommendations/circle` and the `/home` section — inline — done (see L7)

## Log

- L1 (2026-12-27) Proposal: start with diversity (max two albums per artist in the top 10), less popular candidates and negative signals; social surfaces later. User: "si".
- L2 (2026-12-27) T1: pure `arrangeRecommendations` (windows of ten: at most two per artist, positions 5 and 10 for exploration, falling back to rank order). Generation uses it to choose the top 50; the read path uses it to order them, because hiding just-tracked albums shifts positions. Exploration = 60 on-taste albums read by id from a random UUID, only when the 300-album popular pool is full. `reason.explore` is stored in the existing JSON and not returned by the API: no migration, no contract change. RED 3 + missing module, GREEN.
- L3 (2026-12-27) T2: rating <= 4 (full strength) and the latest 100 dismissals (half) lower the weight of their genres, never below 25% of the positive weight, and subtract up to 0.2 for their artist unless favored. `dismiss` enqueues the debounced regeneration, best-effort. RED 4, GREEN. Limitation: the regeneration needs `reco-worker` running; without it, new signals apply on the next cold read.
- L4 (2026-12-27) Finding: with Redis down, a producer enqueue stays pending (measured > 20 s) despite `maxRetriesPerRequest: 5`, so `dismiss` does not await it (RED/GREEN). Pre-existing and not fixed here: tracking, want-to-listen, onboarding and review comments await theirs, so those requests stall while Redis is down. This is also why `reviews.e2e` "creates a comment" times out without Docker; it is not random flakiness as Sprint 1 L9 assumed. Checks: turbo 19/21, api 1 failed (that test) / 803 passed. Not run: postgres specs, including the new exploration one (Docker down).
- L5 (2026-12-27) Docker up. The new postgres spec failed: when one artist fills the pool, the cap fallback also dropped the exploration slots. Fixed (unit RED/GREEN). Postgres specs 14/14 on coda_scratch.
- L6 (2026-12-27) First real MusicBrainz genres (local import, user: "Dale"): `AlbumGenre.weight` is a vote count (up to 13 seen), so one low rating pushed a genre to its floor and one liked album outweighed the onboarding choices. Weights are now relative to the album's strongest genre (RED 2, GREEN).
- L7 (2026-12-29) User accepted the block 2 proposal ("Si"), with Similar Tastes postponed: the local database has 1 user and no follows, so affinity could not be judged. T3: `CircleService` computes on read, no migration. Two choices beyond the specs: favorited albums are excluded too, as in the main list, and followed users without a profile are skipped because the card names them. Web RED 1, GREEN. The API query is proven on coda_scratch (4 specs); written together with its tests, so checked by mutation instead of RED (dismissed exclusion and follow direction both caught).
- L8 (2026-12-31) Checked in the browser on a preview database: the cards match an independent SQL ranking, but the section sat below all 50 "For your ears" cards (about 4,200 px down on desktop, 8,000 px at 390 px). User approved ("Dale") moving From your circle and Your queue above "For your ears". RED 1, GREEN.
