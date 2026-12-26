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
- T2 S4 — inline — todo
- T3 S5 — inline — blocked on decisions
- T4 S6 — inline — todo
- T5 S7 — inline — blocked on scope decision

## Log

- L1 (2026-12-26) User request: "CODA — PRODUCT EVOLUTION & MUSIC DISCOVERY" brief, Sprint 1 only; plan approved with "Start the plan". Open decisions from plan §11 unanswered; started with T1, which depends on none of them.
- L2 (2026-12-26) T1: readActive filters listens/ratings/wantToListen/userFavorites by caller (NOT EXISTS); generation excludes WTL; WTL mark/unmark, deleteListen, deleteRating enqueue debounced regen (best-effort). RED observed for 9 new cases, GREEN after. API suite: 736 pass, 1 fail `reviews.e2e.spec.ts` "creates a comment" timeout — also fails on base (pre-existing). Typecheck + lint green. Not run: postgres integration spec for the relation filter. Risk: none.
