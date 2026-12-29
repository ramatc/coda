# Coda — Product Evolution Roadmap

Living document. Resume from here after any context reset. Last update: 2026-12-27.

Guiding question: "What album did I listen to thanks to Coda that I would probably never have found on my own?"

Product goals: record musical history, build a musical identity, discover unlikely albums, share opinions, find people with similar taste, turn recommendations into real listens. Keep Coda's visual identity, Brand Kit and existing components.

| Sprint | Name                   | Status                                                                                       |
| ------ | ---------------------- | -------------------------------------------------------------------------------------------- |
| 1      | Discovery to Listening | Done (PRs #92–#96 merged)                                                                    |
| 2      | Artist Exploration     | Done (PR #97 merged)                                                                         |
| 3      | Recommendations V2     | In progress — block 1 (diversity, exploration, negative signals), block 2 (From Your Circle) |

## Sprint 1 — Discovery to Listening (done)

Source of truth: `odd/tasks/discovery-to-listening.md`.

- T1: recommendations exclude listened, rated, saved (Want to Listen) and dismissed albums at read time; generation excludes WTL; inverse operations enqueue a debounced regeneration.
- T2: `GET /recommendations` returns `{ status, items }` (ok | needs_preferences | no_candidates | exhausted) with per-status empty states.
- T3: card actions "Save" / "Listened" / "Not for me", Undo toast, optional rating after listen.
- T4: "Your queue" strip on home (latest 6 saved albums).
- T5: `ProductEvent` model (additive migration), `POST /events`, 14-day recommendation→listen attribution metric.
- Product decisions: card copy in English; rating offered after a listen but optional (Letterboxd-like).
- Known notes: event `albumId` has no FK/rate limit; 5-min regeneration debounce delays re-eligibility.

## Sprint 2 — Artist Exploration (done)

Goal: turn artist search into a full exploration experience. Expected journey: search an artist → open their profile → explore the discography → spot unheard albums → save one to Want to Listen → see what friends thought.

Scope:

1. `/artists/[id]` page: name, image when available, genres, discography, top-rated albums, personal stats, unheard albums, featured community reviews. Real catalog data only; never invent images, bios or metrics; optional data never blocks.
2. Interactive discography: sort (newest, oldest, top rated, popularity); filter (all, listened, unheard, saved); pagination, empty states, large discographies; album/EP/single/collab distinction only if the data model supports it; reuse Sprint 1 quick actions (save, log listen, personal rating, album detail).
3. Cross navigation: artist names linkable from search, album cards, album detail, recommendations, lists, feed, personal activity, user profile. Fix shared components first; no nested links; preserve back navigation.
4. SEO/public: anonymous access, dynamic metadata, Open Graph, canonical URL, sitemap, public vs personal data separation, 404 for unknown artists, sign-in from private actions keeping context. Personal data never in public responses or shared caches.
5. Visual: editorial, cover-led, brand violet, mobile-first, subtle motion; no dashboard look, no card overload, no Spotify clone.
6. Personal artist stats (e.g. "5 of 8 albums listened", personal average, pending count, personal favorite) only when backed by data.
7. Acceptance criteria: see the Sprint 2 feature document once created (`odd/tasks/artist-exploration.md`).

Phase status:

- [x] Phase 0 — Explore (audit) — findings below
- [x] Phase 1 — Design (approved 2026-12-26: "Sigamos")

Phase 0 findings (2026-12-26):

- `Artist` has only `name`, `imageUrl?`, `mbid?`, `spotifyId?`: no genres, popularity, bio or slug. Genres live on albums (`AlbumGenre`); popularity is `Album.popularityScore`.
- No album-type field, so album/EP/single cannot be told apart. Discography = `Album.primaryArtistId` (`AlbumArtist` exists but ingestion never writes it, so there is no collab data).
- No artists API endpoint and no `/artists/[id]` route. Artists are indexed in Meilisearch (by name only).
- Artist names are never links. 8 surfaces nest the name inside the album link and need restructuring.
- Middleware does not protect `/artists`, so it is public by default. `GET /albums/:id` (`@Public` + `OptionalClerkGuard`) is the pattern for public + viewer data. The sitemap needs artists on both API and web.
- Spotify ingestion takes artist name and image from simplified objects, so `imageUrl` may be mostly null. There is a shared "Unknown Artist" row to exclude.
- [x] Phase 2 — Implement (T1–T7, see `odd/tasks/artist-exploration.md`)
- [x] Phase 3 — Verify (tests, lint, typecheck, build, browser pass at 390/768/1440 signed in)
- [x] Phase 4 — Document (this file + feature doc)

Delivered: `GET /artists/:id`, `GET /artists/:id/albums` (sort/filter/cursor; personal filters need a session; `Cache-Control: private, no-store`), the public `/artists/[id]` page (metadata, OG, canonical, 404), the interactive discography with Save/Listened/rate (view kept in the URL), artist links across the app via `ArtistLink`, and artist pages in the sitemap.

Pending / limitations: Meilisearch reindex so search album hits carry `primaryArtistId`; no album type (album/EP/single) or collaborations in the data model; popularity and artist images are empty with the current Spotify ingestion (simplified objects); browser pass of the anonymous view and reviews/top-rated with real data; offset pagination is fine for hundreds of albums, not thousands.

## Sprint 3 — Recommendations V2 (current)

Source of truth: `odd/tasks/recommendations-v2.md`. Block 1: at most two albums per artist in each ten, ~20% exploration picks once the catalog outgrows the popular pool, and low ratings / dismissals lowering their genres and artist. Block 2: From Your Circle, albums rated 8 or more by people the viewer follows. Similar Tastes and offline metrics wait for real user activity.

Audit current algorithm; reduce popularity bias; diversify candidate sources; negative signals (low ratings, dismissals); followed users' ratings; taste affinity between users; better explanations; good cold start; offline metrics; privacy and performance.

Surfaces: For You, Under the Radar, From Your Circle, Similar Tastes.

Preliminary criteria: ~20% exploration candidates with enough catalog; max two albums per artist in the top ten when diversity allows; explanations backed by verifiable data; exclude listened, saved and dismissed; works without social data.

Sprint 2 must make this easier (e.g. reusable artist/album aggregates) without building Sprint 3 features.

## Product decisions log

- 2026-12-26 — Sprint 1 decisions: see above.
- 2026-12-26 — Sprint 2: hide the popularity sort without data; top rated needs >= 3 ratings; followed users' reviews first (viewer block), then community by likes; URL by id; no-image fallback = 4-cover mosaic; Unknown Artist → 404; artist sitemap cap 1,000 (list cap 9k → 8k).
