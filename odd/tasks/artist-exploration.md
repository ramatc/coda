# Artist Exploration (Sprint 2)

Objective: artist page + interactive discography + cross navigation. Branch `feat/artist-exploration`. Delivery: ask-on-risk, one PR per task. Runner: vitest.

## Specs

- S1 (2.1) `/artists/[id]`: "Nombre del artista. Imagen cuando esté disponible. Géneros musicales. Discografía. Álbumes mejor valorados. Estadísticas personales del usuario. Álbumes todavía no escuchados. Reseñas destacadas de la comunidad." "Utilizar únicamente información real disponible en el catálogo." "No inventar imágenes, biografías, métricas ni información musical."
- S2 (2.2) Sort "Más recientes. Más antiguos. Mejor valorados. Popularidad."; filter "Todos. Escuchados. Sin escuchar. Guardados."; pagination, empty states, large discographies; actions: save, log listen, personal rating, album detail.
- S3 (2.3) Artist names navigable from search, album cards, album detail, recommendations, lists, feed, activity, profile; no nested links.
- S4 (2.4) Public, metadata, OG, canonical, sitemap, 404, sign-in keeps context. "Garantizar que la información personalizada de un usuario nunca se exponga mediante respuestas públicas o cachés compartidas."
- S5 (2.5) Editorial, cover-led, mobile-first visual direction.
- S6 (2.6) Personal stats only when backed by data.
- S7 (2.7) Acceptance criteria list (no N+1, tests, a11y, reduced motion, lint/typecheck/build).

Approved decisions (L2): popularity sort hidden if `popularityScore` is mostly 0 (verify in DB); top rated needs >= 3 ratings; featured reviews = followed users first (viewer block), then community by likes; URL by id; no-image fallback = 4-cover mosaic. "Unknown Artist" → 404.

## Tasks

- T1 S1,S4,S6 — `@coda/types` contract + `GET /artists/:id` — inline — done (see L3)
- T2 S2 — `GET /artists/:id/albums` sort/filter/cursor — inline — done (see L4)
- T3 S1,S4,S5,S6 — web page `/artists/[id]` — inline — done (see L5)
- T4 S2 — interactive discography + reused actions — inline — done (see L6)
- T5 S3 — `ArtistLink`, search + album detail — inline — done (see L7)
- T6 S3 — remaining surfaces (8 nested) — inline — pending
- T7 S4 — sitemap — inline — pending
- T8 S7 — browser pass 390/768/1440, keyboard, docs — pending

## Log

- L1 (2026-12-26) User request: Sprint 2 brief "CODA — PRODUCT EVOLUTION & MUSIC DISCOVERY" (Phase 0+1 only, wait for approval). Proposal delivered; see `docs/product-evolution-roadmap.md`.
- L2 (2026-12-26) User: "Sigamos" — accepted the proposal and its five recommended decisions; start T1.
- L3 (2026-12-26) T1: `artistDetailSchema` in `@coda/types`; `ArtistsModule` with `GET /artists/:id` (`@Public` + `OptionalClerkGuard`, `Cache-Control: private, no-store`, `Vary: Authorization`). The public part is the same for every caller: genres (album weight sum, top 3), cover mosaic (4), top rated (>= 3 ratings, top 5), featured non-spoiler reviews (by likes). `viewer` is null when anonymous or unsynced: listened = listened OR rated, rated, average, pending saved, favorite, and reviews by followed users. Unknown Artist placeholder → 404. 9 queries, constant in discography size. RED observed (module missing); 13 unit + 4 e2e GREEN; `artists.postgres.spec.ts` 1/1 on coda_scratch; api 772 pass, types 7; lint/typecheck green. Risk: none (additive public route; exported a constant).
- L4 (2026-12-27) DB check (backup `../coda-backups`, SELECT only): local `coda` has 10 albums, all `popularity_score = 0`; 8 artists, none with `image_url`. T2: `GET /artists/:id/albums?sort=newest|oldest|top_rated|popularity&filter=all|listened|unheard|saved&cursor&limit` (contract `artistAlbumsQuerySchema` / `artistAlbumsPageSchema`). Album keys are loaded once, then sorted, filtered and sliced in memory, with an offset cursor and missing values last. Personal filters without a session → 401; bad query → 400. `popularityAvailable` tells the web to hide the popularity sort. `saved` = saved and not resolved. Item viewer: resolved, score, wantToListenId. 7 queries at most. RED 9, GREEN; e2e 6/6; postgres 1/1 on coda_scratch; api/types lint, typecheck and test green. Risk: none.
- L5 (2026-12-27) T3: `lib/artists.ts` (`fetchArtistDetail` validated with zod, `no-store`, 404/400 → `ARTIST_NOT_FOUND`; `fetchArtistAlbums` for T4). `app/artists/[id]/page.tsx` follows the album page pattern: anonymous gets no gate, no shell and a sign-in prompt that returns here; signed in gets the onboarding gate and AppShell; unknown artist → 404. Metadata is read anonymously and has a canonical URL and Open Graph `profile` (Next has no `music.musician` type), using the image or the first mosaic cover. `artist-view.tsx` is presentational. Header: portrait, or a decorative 4-cover mosaic, or nothing. Then "Artist" eyebrow in violet, big name, genres · album count, and "You · X of N listened · avg · in your queue · favorite" only when there is activity. Top rated: horizontal scroll on mobile, 5 columns on desktop. Reviews: followed users first, deduplicated, max 3, serif quotes (the serif is reserved for reviews). Discography slot (children) for T4. Motion: hover lift with `motion-reduce`. RED observed for lib and view (modules missing); the page test was written after the page. web 74 files green, lint/typecheck/build green. Risk: none.
- L6 (2026-12-27) T4: `artist-discography.tsx` client island. The server renders the first page (newest/all) into the HTML. Sort is a `<select>`, with "Popular" only when `popularityAvailable`. Filters All/Listened/Unheard/Saved are an `aria-pressed` group shown only when signed in. A change refetches from page 1 and aborts the stale request; "Show more" appends the next cursor; empty copy per filter; retryable load error; `aria-busy`. Cover + title are one link, actions sit outside it, so links never nest. Actions reuse the Sprint 1 helpers: Save/Saved (optimistic, rolled back) via `markWantToListen`/`unmarkWantToListen`; ✓ logs a listen (`markListened`), then the shared `RateAfterListen` (optional `rateAlbum`). `router.refresh()` updates the header stats. Personal marks are "You 9" in violet or "Listened". RED observed (module missing); 11 island tests + updated page tests green; web 75 files, lint/typecheck/build green. Risk: none.
- L7 (2026-12-27) T5: shared `app/artists/artist-link.tsx` (renders plain text without an id, never nested in an album link). Search artist hits and the album detail artist name now link to `/artists/{id}`. RED 2 → GREEN; web 75 files, lint/typecheck/build green. Risk: none. T6 finding: activity, feed, lists, reviews, search album hits, want-to-listen, onboarding, popular and landing payloads carry only `primaryArtistName`, not the id. T6 therefore needs an additive `primaryArtistId` in those API projections and in the Meilisearch album document; existing search docs lack the id until the next reindex, and ArtistLink falls back to plain text meanwhile.
