# Recommendations V2 (Sprint 3)

Objective: more diverse, less popularity-bound recommendations that learn from negative signals. Branch `feat/recommendations-v2`. Delivery: ask-on-risk. Runner: vitest.

## Specs (block 1; from `docs/product-evolution-roadmap.md`)

- S1 "max two albums per artist in the top ten when diversity allows".
- S2 "~20% exploration candidates with enough catalog"; "reduce popularity bias; diversify candidate sources".
- S3 "negative signals (low ratings, dismissals)".
- S4 "explanations backed by verifiable data; exclude listened, saved and dismissed; works without social data"; good cold start.
- Out of scope for block 1: followed users' ratings, taste affinity, "From Your Circle", "Similar Tastes", new home surfaces, offline metrics.

Assumptions: low rating = 4 or less; an explicit genre choice is never erased by negative signals; a favored artist is never penalized.

## Tasks

- T1 S1,S2,S4 — artist cap + exploration sample, applied on generation and on read — inline — pending
- T2 S3 — negative taste signals; dismiss enqueues the debounced regeneration — inline — pending

## Log

- L1 (2026-12-27) Proposal: start with diversity (max two albums per artist in the top 10), less popular candidates and negative signals; social surfaces later. User: "si".
