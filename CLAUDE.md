# ComixCatalog — Claude Code Project Briefing

> Solo founder project, part-time around a separate day job as of 2026-09-08. Built in Chicago. Goal: replace bartending income with recurring revenue. No fixed date — see `docs/LAUNCH_CHECKLIST.md`'s header; the "end of summer 2026" target here assumed full-time hours that aren't the current reality.
> Tagline: "Built by collectors, for collectors."
> Site: comixcatalog.com | @comixcatalog

---

## The North Star

**ComixCatalog is a Discogs body wearing comic-shop clothes.** (Reframed 2026-09-13 — full reasoning in `docs/north-star/NORTH_STAR.md` §1/§1.2, don't duplicate it here, just don't contradict it.)

The architecture is still Discogs: a comprehensive community-built database, personal collection management, and a trusted peer-to-peer marketplace, one platform, strong collector identity. When in doubt about whether a **capability** belongs, ask "does Discogs do this, and does it make sense for comics?"

But that comparison is retired as the *external* pitch — "catalog + tracker + future marketplace, kind of like Discogs" makes a new visitor translate before they care. Externally this is **"the comic shop that belongs to you"** — Collect / Discover / Connect, not catalog / track / marketplace. How a shipped capability gets *named and explained* (copy, onboarding, empty states, notifications) runs through the comic-shop test, not the Discogs one. Two different questions — see NORTH_STAR.md §1.2 before writing user-facing copy.

---

## What This App Is

ComixCatalog is an all-encompassing comic book database, collection manager, and marketplace. It serves collectors across the spectrum:

- **Serious collectors** — Track collections with granular specificity: variants, newsstand vs. direct editions, formats, CGC/CBCS slab grades, cert numbers, estimated values
- **Casual collectors** — Find missing issues from runs or story arcs, browse key issues
- **Sellers** — List key issues or newsstand books via an integrated marketplace
- **Everyone** — Know the real-time estimated value of their collection

The app is **stable and content-rich** (217k series, 2.5M issues, year-aware publisher resolution shipped). The current bottleneck is **revenue infrastructure** — Stripe + PDF + valuation pipeline — not core stability.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | Next.js (App Router) |
| Backend / API routes | Python scripts + Next.js API routes |
| Database | Supabase (Postgres) |
| Payments | Stripe Checkout + Connect marketplace test flow. Durable delivery records live in `stripe_events`; migration 0070 adds payout holds and transfers. |
| Comic metadata | Grand Comics Database (GCD) |
| Cover images | ComicVine API (free tier only — no paid tier appears available; supplemented by GCD covers and future user uploads) |
| Valuation data | **eBay Marketplace Insights API** (sold-comps) — replacing stalled GoCollect integration. Awaiting account approval as of May 21, 2026. CGC pop reports and Heritage Auctions are future supplemental sources. |
| Automation | **`cover-ingest.yml` runs hourly** (real ComicVine ingest). **`weekly-refresh.yml` + `gap-probe.yml` run Mon+Thu 08:00/09:00 UTC** (changed from Monday-only 2026-09-12 — once-a-week gap-list regen was getting fully consumed by the hourly ingest in ~4 days, causing a recurring multi-day stall). `cron-watchdog.yml` force-triggers either if its last success exceeds a 5-day grace window. Requires `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` as repo secrets. |
| Marketplace sweep | `marketplace-sweep.yml` runs every 15 minutes with `STRIPE_MKT_SECRET_KEY`; webhooks use `STRIPE_MKT_WEBHOOK_SECRET` and `STRIPE_MKT_CONNECT_WEBHOOK_SECRET`. |
| Styling | Tailwind CSS |
| Config | `next.config.mjs`, `tailwind.config.cjs`, `postcss.config.cjs` |

### Cover scanning

`POST /api/cover-scan` accepts an authenticated, client-resized cover image and uses `claude-opus-5-5` to extract visible catalog metadata. It requires the server-only `ANTHROPIC_API_KEY`. The daily limit is 100 scans for every signed-in member, measured per UTC day (a cost cap, not a Pro feature, since 2026-10-07). `PATCH /api/cover-scan` records the issue chosen from a scan result.

**Versions (Nov 21, 2026).** A scan result is one issue that carries every version on file (`versions`: regular, newsstand, printings, cover variants, up to 40). `collapseCoverPrintings()` preselects the version the cover's `edition_clues` name (artist, "virgin", "Sixth Printing", "newsstand edition") only when every distinctive word of that version's name was read and exactly one version fits best; otherwise the regular edition. Hedged clue parts ("direct/newsstand not determinable", "suggests newsstand", "signature appears to be Mark Brooks") don't count (a live scan of a main cover landed on the Brooks variant on that guess, 2026-11-21), a clue naming both direct and newsstand cancels both, and a price variant (Canadian, UK) needs an explicit "variant"/"edition" claim because nearly every cover prints those prices. Checked against 387 confirmed scans: 0 changed issue, 45 changed version, each on an explicit claim. A variant shows only a cover filed under its own issue id. The scanner shows "Which version is yours?" on every match, including search picks (versions from `GET /api/collection/version`); `PATCH` accepts a listed version; adds save `variant_label` the same way the library's version picker does. A scan that finds nothing always says why and offers search: virgin and full-art covers have no title to read (onlyvariants, 2026-11-20: six slabbed virgins ended on a bare photo). Tests: `npm run test:cover-scan`.

**One-shots and FCBD (Dec 2, 2026).** GCD numbers a book with no printed number "[nn]" (one-shots, specials, Free Comic Book Day). Candidate lookup lives in `src/lib/coverScanCandidates.js`. A read with no leading number ("nn", "FCBD", blank) looks for "[nn]" issues, and a "1" falls back to "[nn]" only when no real #1 qualifies (`scanIssueFilter()`, the CSV importer's rule). An FCBD title also searches FCBD series by each distinctive word, and matches a series when every distinctive word of GCD's name was read (`fcbdSearchWords()`, `fcbdTitleScore()`), because GCD names them like "Free Comic Book Day 2025: General [Critical Role / Black Hammer]". Before this, nine of one member's scans ended "not in catalog" for books we had. Replayed against live data: 8 of those 9 now match (the Marvel 2005 FCBD book is GCD #4 with no number on its cover), and 300 of 300 recent picked scans still offer the picked book. **Blank numbers (Dec 22, 2026):** `scripts/discoverGcdSeries.js` stored GCD's blank listing descriptor as a null `issue_number` instead of GCD's own "[nn]" for 1,716 numberless books, so a scan of The Darkness versus Angelus #1 found nothing. `isNumberlessIssue()` now counts a null or blank number as numberless, the scan query asks for null too, and `provisionalIssueRows()` stores "[nn]". Covers print "vs." where GCD writes "versus": `titleTokens()` reads them as one word. Replayed on the 300 most recent picked scans: 298 offer the picked book, the same as before.

Scan records live in `cover_scans`. Original photos are retained in the private `cover-scans` storage bucket at `<user_id>/<scan_id>.jpg`; service role writes, and owners may read their own objects. Migration: `scripts/migrations/0040_cover_scans.sql`.

---

## Project Structure

```
comixcatalog-beta/
├── .claude/                        # Claude Code settings
├── src/                            # Next.js app source (App Router)
├── public/
│   ├── covers/                     # LEGACY — local cover stubs, to be removed. ComicVine/GCD are the cover sources.
│   ├── avatars/                    # LEGACY — placeholder hero avatars, to be replaced with user image upload
│   ├── favicon/
│   ├── icons/
│   ├── img/
│   ├── sqljs/                      # sql.js WASM (SQLite in browser)
│   ├── sqlite.worker.js
│   ├── wa-sqlite.wasm
│   └── fallback-cover.png
├── scripts/                        # Node utility/migration/diagnostic scripts (this is where new work lives)
├── comicvine_api_output/           # Logs + CSVs from ComicVine ingestion
│   ├── ingest_*.log
│   └── issues_uploaded.csv
├── canonical_covers_diagnostic.py  # Cover URL validation tooling
├── comicvine_api_to_supabase.py    # ComicVine → Supabase cover ingestion
├── gcd_scraper_to_supabase.py      # GCD COVERS scraper — NOT a metadata ingester. Targeted backfill that scrapes comics.org HTML for issues already in user_collections that lack a canonical_covers row.
├── generate_comics_seed.py         # Seed data generation
├── series_lookup_diagnostic.py     # Series lookup debugging
├── scrape.py                       # General scraping utility
├── comics_seed.csv                 # Seed data
├── codebase.txt                    # Codebase snapshot (may be stale)
├── .env.local                      # Environment secrets (never commit)
├── jsconfig.json
├── eslint.config.mjs
└── package.json
```

Note: `target_volumes_seed.py` was referenced in older briefings but has been removed.

---

## Data Sources — Critical Context

### GCD (Grand Comics Database)
- **Primary source of truth** for all comic metadata: series, issues, story arcs, variants, publishers
- Tables prefixed `gcd_*` (`gcd_series`, `gcd_issues`, `gcd_publishers`)
- **Important:** `gcd_scraper_to_supabase.py` does NOT populate these tables. It's a *covers* scraper that hits comics.org HTML for issues in user collections. The metadata tables came from an old GCD dump and can lack entire series. `scripts/importGcdSeries.js --gcd-ids=...` imports a known missing series and its issue details. `gcd-publisher-sync.yml` follows a completed publisher pass with a cursor-based walk of GCD's series list, adding eligible English-language US and Canadian gaps without per-series requests. `gcd-issue-refresh.yml` tops up issue details for active catalog targets every 3 hours.
- **GCD bulk-dump audit (May 19, 2026):** investigated whether the dump's `gcd_cover` table could 10x our coverage. **DEAD END.** Two reasons: (a) the user's local dump is metadata-only — no cover tables at all; (b) even if we had cover IDs, `files1.comics.org` is fully Cloudflare-walled — every request returns `Cf-Mitigated: challenge` regardless of User-Agent or Referer. This also explains why `gcd_scraper_to_supabase.py` never wrote a row: same Cloudflare wall. Treat that script as dead code pending removal.

### ComicVine
- Used **only for cover images** for the GCD catalog, not as a general metadata source
- Member-added books that are not on GCD are the narrow exception: `scripts/syncComicDetails.js` supplies dates, credits, characters and story arcs from ComicVine. It never requests or stores descriptions or decks.
- Ingested via `comicvine_api_to_supabase.py`
- Free tier only: ~200 req/hour, 1 req/sec, ~150k req/month ceiling. **No paid tier appears to exist** since Fandom acquired CBS Interactive's API portfolio.
- This constrains our cover ingestion strategy: pure-ComicVine path can't scale fast. Must combine with GCD covers and user uploads.

### Valuation (eBay sold-comps) — replaces GoCollect
- **GoCollect integration is dead** — they did not respond to outreach. Mentions of GoCollect in older code/comments are aspirational, not active.
- **eBay Browse API was the original plan and DOES NOT WORK** — Browse returns only *active* listings, not sold ones. The right endpoint is **eBay Marketplace Insights API**, which exposes `lastSoldPrice` + sale records but requires application + approval (NOT auto-granted by signup). User is awaiting Insights approval as of May 21, 2026; see [[project-ebay-blocked]] memory file.
- **Pipeline foundation already shipped** (May 20, 2026):
  - `market_comps` table — `scripts/migrations/0006_market_comps.sql` (applied)
  - `src/lib/valuation.js` — `gradeBucket()`, `snapToCgcGrade()`, `bucketFallbacks()`, `median()`
  - `src/lib/compMatch.js` — `compMatchesIssue()` / `filterCompsForIssue()`: decides whether a listing title is this exact issue (same series, in-range year, a plain copy, not a reprint/facsimile/later printing/signed/variant/lot). Applied at write time in the fetch script and again at read time, so rows stored before it existed stop counting too. Tests: `npm run test:comp-match`.
  - `src/lib/compValue.js` — `valueFromComps()`: the one valuation implementation (filter → bucket chain → low-grade slab proxy for ungraded books → cover-price floor from 1990 on only; pre-1990 books with no clean comps show no value).
  - `src/lib/marketValue.js` — `getMarketValuesBulk()` loads comps + issue/series metadata and calls `valueFromComps()`; `getMarketValue()` is a one-item wrapper.
  - **PriceCharting leads (Nov 20, 2026):** `src/lib/pcValue.js` values a copy from `pricecharting_prices` (sold-based): slab = guide price at its grade (half grades interpolated), raw = ungraded price capped at the slab price for its recorded condition. A raw copy with a condition also carries `graded_at` (the guide price graded at that condition, only when higher); the library shows it as "Graded 9.4: $150.00" beside the value and it is never counted. On an issue page the value card and a line under Condition & Grade show the viewer's own copy from the guide already on the page (`src/lib/guideCopyValue.js`, which calls `pcValueForCopy`), so they follow a grade the moment it is saved. The order lives in one place, `valueCopy()` in `src/lib/copyValue.js`, called by `getMarketValuesBulk()` and by `scripts/lib/collectionValues.js` (snapshot, value email): edition guide, edition comps, regular cover's guide, regular cover's comps, cover-price floor. Later printings (`isLaterPrinting()` on `gcd_issues.variant_name`: 2nd printing, reprint, facsimile) skip their own comps and never borrow the regular cover: eBay results for a later printing are mostly first printings (a TMNT #2 second printing showed $500 from first-printing CGC 9.8 asking prices, 2026-11-20). Tests: `npm run test:pricecharting`. Every shown guide value links its PriceCharting page (terms 2026-11-10); totals carry a "Values by PriceCharting" credit. Library value cache keys are `mv3:`. Issue pages with a guide add "Value & Price Guide" to the title and name PriceCharting in the meta description (`issueTitle()` in `src/lib/issueSeo.js`); never put dollar figures in titles, descriptions or other search snippets, since a snippet cannot carry the required link.
  - `src/lib/ebayTitleParser.js` — parses listing titles into structured grade/issue/bucket
  - `scripts/fetchEbayComps.js` — live daily job (Browse API, asking prices). Pre-2000 issues get a second search with the year appended, merged on listing id.
  - `/api/library-hydrate` + library UI already wired to display `auto_market_value` when comps exist. Renders nothing while table is empty.
  - **Hydration is cached per book in `library_item_cache` (migration 0069, Oct 14, 2026)**: keys `gcd-<id>` / `<comic uuid>` for the card and `mv:<issue>:<grade>:<slab>:<condition>` for a value, shared by every collector. Stored entries are served, missing ones computed in the request, entries older than 10 min recomputed in the background (`after()`). An entry depends only on its own book, so if you change how a card or value is computed, the cache refreshes within 10 minutes of the next view; bump the key prefix if old entries must never be shown. Values are per copy (Nov 24, 2026): the library page asks `/api/library-hydrate` about any copy with no value yet or whose grade changed, even when its book is already hydrated, so a second copy or a regrade gets a Worth line and counts in the total. The grade each saved value belongs to is kept beside it (`hydrate:mvk:<user>`), so a regrade made on the issue page isn't shown the old value. `GradeEditor` reloads its fields from the saved copy every time it opens, and every caller must pass every field it saves (`gradeFromItem()` on the library; the issue page builds the same set), or Save writes blanks over them.
- Future supplemental sources: CGC pop reports (slab values), Heritage Auctions API (auction comps for keys), MyComicShop buy-list (floor price).
- **Facebook Marketplace was considered and ruled out** — no API since deprecation, scraping is hostile + TOS-violating, and FB doesn't expose sold prices (only asking prices). Bad signal-to-noise even if scrapable.

---

## Cover Coverage — Canonical Metric

**When asked "where are covers at?" — don't re-derive this from scratch or eyeball two unrelated raw counts.** Read `reports/cover-coverage-history.json` (latest entry + trend vs. the prior row) and, if the user wants the last day/two's activity too, glance at `reports/covers-latest.html` or recent `canonical_covers` inserts. Both are regenerated nightly (06:00 UTC, `.github/workflows/nightly-cover-report.yml` → `scripts/generateNightlyCoverReport.js`) and committed to the repo, so this should almost never require a fresh DB query. If the history file looks stale (>2 days old), run `node scripts/reportCatalogCoverage.js` for a live number.

**The one number that matters is allowlisted-corpus coverage** — covered issues ÷ every issue from a real, commercially-released US-market series (~45 publishers in `US_PUBLISHER_ALLOWLIST`, variant-deduped), computed in `scripts/lib/coverageMetrics.js`. Baseline as of 2026-08-28: **87,799 / 255,070 covered (34.42%)**, 167,271 issues remaining, 3,218 of 47,236 allowlisted series have at least one cover.

Two other numbers exist and are both traps if used alone:
- **Raw** (`canonical_covers` rows ÷ all 2.4M `gcd_issues`): denominator is mostly foreign reprints/licensed editions/GCD ephemera nobody will ever search for. Always looks catastrophically low (~4.6%) — not actionable, don't lead with it.
- **Total covers vs. total series** (e.g. "109k covers, 207k series, so ~100k to go"): **this comparison is invalid** — one is per-issue, the other is per-series, and a series can have anywhere from 1 to 900+ issues. This exact mistake happened live on 2026-08-28; don't repeat it.

Don't confuse this with the separate "launch-gate priority" coverage number sometimes seen in scripts (covers ÷ issues tied to real user collections/wishlists/featured picks) — that one's denominator is small and cherry-picked, always looks great, and says nothing about the other ~44k untouched series.

At current ComicVine free-tier ingest pace (hourly cron, rate-limited), closing the ~167k-issue gap is a multi-month project, not a sprint — see `reports/cover-coverage-history.json`'s day-over-day `allowlistedCoveragePct` delta for the actual real-world pace rather than guessing.

---

## Database Schema — Know These Exactly

### Column Names (these have caused bugs — use exact names)
- `grade_numeric` ← NOT `grade_num`
- `slab_company` ← NOT `slab_comp`
- `gcd_issue_id` — **integer** column. Always coerce explicitly via `Number()`, never rely on Postgres implicit string→int casting.

### Two parallel "series" tables — DO NOT confuse
- `series` — **canonical / app-facing**. UUID primary key. Has resolved publisher, cached counts, title_normalized for search. This is what API routes should join.
- `gcd_series` — **raw GCD mirror**. `gcd_id` integer primary key. Holds `name`, `sort_name`, `year_began`, `year_ended`, `publisher_gcd_id`, and (migration 0028, 2026-09-21) `publishing_format`, `binding`, `format_notes`, `format_synced_at`, filled incrementally from GCD's API by `scripts/syncGcdSeriesFormat.js`. `src/lib/seriesFormat.js` turns those into "is this a collected edition"; null format = not synced = treated as not collected. Currently surfaced for `publisher_gcd_id` (series-level publisher resolution); `sort_name` and `year_ended` are available for future ordering/prune work.

### Backup tables — DO NOT query
- `series_backup`, `series_foreign_prune_backup`, `series_zero_issue_backup` — leftovers from past migrations. Read-only safety nets, not live data.
- `comics_predupe_backup` — snapshot from May 2026 `dedupeComicsByContent.js` run that removed 1.65M legacy GCD-ingest rows from `comics`. Safe to drop after ~30 days clean.

### Tables (Supabase `public` schema)

### Social

Messages may attach a catalog issue through `messages.gcd_issue_id` and optionally a specific copy through `messages.collection_id`. The inbox is two-pane (Nov 2026): `src/app/inbox/layout.js` keeps the conversation list (`src/components/inbox/ThreadList.js`, data from `useInboxThreads()`) mounted while `/inbox/<username>` renders `src/components/inbox/ThreadView.js` on the right; phones show one pane at a time. ThreadView and ThreadList take a `variant` ("pane" | "dock") so the chat dock reuses them. Emoji (Nov 2026): `src/lib/emoji.js` is the picker set, the Slack-style :shortcode: table (autocomplete after 2 characters; a complete :code: converts as you type and on send) and the reaction allowlist. Reactions live in `message_reactions` (migration 0117, which also publishes `messages` for realtime; before it, new messages only arrived on the 10 s poll). Browsers read reactions under RLS and write only through `POST /api/messages/reactions` (participants, blocks, allowlist, 300 an hour). Reaction controls hide if the table can't be read. Tests: `npm run test:emoji`. Message actions (Nov 24, 2026; hover since Dec 17): a click, tap or Enter on a message opens its action bar (quick reactions, more emoji, Reply, Edit, Copy text), which closes after any action, on a click elsewhere, or on Escape; with a mouse the bar (first three reactions) also shows on hover through CSS `:hover` only, never `:focus-within`, which kept the old hover bar hanging after a click. Slack layout (Dec 17, 2026, Tony: "more like slack"): flat rows with avatar, name and time; a run from one person groups under one name until 5 quiet minutes, a new day or a site note (`shouldStartMessageGroup()` in `src/lib/messageThreads.js`), grouped lines show their time in the gutter on hover; sticky day pills; a red New line at the first message unread when the thread opened (`firstUnreadId()`); site notes are a ComixCatalog row; Block, Report and View profile live in the header's ⋯ menu (now in the dock too); the composer is one box with emoji and send along its bottom, and Up in an empty box edits your last message. The thread stays pinned to the bottom while book cards and reactions load, as long as you were at the bottom. Reply sends the answered message as a leading "> " quote line plus a blank line, then the reply (`src/lib/messageQuote.js`: `buildReply()`, `splitQuote()` for bubbles and list previews), so it needs no schema change. Links and edits (Dec 17, 2026, from a member’s feedback): links in a message are clickable (`messageParts()` in `src/lib/messageLinks.js`); comixcatalog.com links open in place so the chat dock stays open, other links open in a new tab, and only those carry the "never pay through a link" warning. A link to `/issue/gcd-<id>` shows that book’s card under the bubble, up to three (`linkedIssueIds()`). The sender can edit a message for 15 minutes, like comments, except system notes and order threads (`src/lib/messageEdit.js`): Edit in the action bar loads it into the composer, a reply keeps its quote, and `PATCH /api/messages/[id]` checks sender, window, blocks and length, sets `edited_at` (migration 0125) and re-runs the payment-term flag. Bubbles show "edited"; realtime UPDATE events carry edits to the other side. Until 0125 is applied the thread loads without `edited_at` (Postgres 42703) and Edit stays hidden. Tests: `npm run test:emoji`. Chat dock (Nov 2026): the header's inbox button opens `src/components/inbox/ChatDock.js` (mounted in the root layout) instead of navigating: a panel bottom-right on desktop (380 by 600px by default; members drag its top-left corner or use arrow keys on it to resize, the size is kept in localStorage `cc:chat-dock-size`, double-click resets), on phones a bottom sheet about two thirds high over the dimmed page (Dec 17, 2026, Tony: "it should open smaller"; the handle grows it to full height, a tap on the page closes it, and it follows `visualViewport` so the composer rides above the keyboard), list and conversation in their "dock" variant, open state and conversation kept in sessionStorage across pages. Ctrl/cmd/middle click and any click on /inbox follow the link as before; `openChatDock(username)` in `src/lib/chatDock.js` opens it from anywhere. Block and Report are hidden in the dock (the expand button opens the full inbox). Issue pages show privacy-filtered public collectors in Have it, Want it, and Selling groups so conversations begin with a book.

#### `profiles`
PK `id` (uuid, FK → `auth.users.id`).
Columns: `username`, `is_public`, `created_at`, `avatar_key`, `avatar_url`, `is_founding_collector`, `is_pro`, `membership_tier`, `stripe_customer_id`.
- `is_pro` is the Stripe-driven flag. Admin is treated as Pro via `ADMIN_ID` short-circuit, NOT this column.
- `stripe_customer_id` is mode-sensitive — a live-mode `cus_…` will fail under a test-mode key (we hit this).
- `is_patron` (migration 0110, Nov 2026) shows a Patron badge on public profiles for Patreon supporters. There is no Patreon API link: Tony grants and revokes it from /admin (same tool as comped Pro). Server-only, like the columns below.
- **`is_pro`, `is_founding_collector`, `membership_tier` and `stripe_customer_id` are server-only (migrations 0032a/0032b/0049).** A trigger rejects client changes because owners could otherwise grant themselves a membership. Browsers can read `membership_tier` but not `stripe_customer_id`, so client code must select explicit columns from `profiles`, never `select("*")`.

#### `seller_accounts` (migration 0068)
Private Stripe Connect onboarding and seller-standing state keyed by `user_id`. Owners can read their own row; all writes use service-role functions. Includes the Stripe account ID, mode and capability flags, tier, payout freeze, requirements, and completed-order count.

#### `follows` (migration 0048)
One-way member relationships keyed by `(follower_id, followee_id)`. Participants can read rows; all writes use the rate-limited `/api/follows` service route, which also enforces privacy and blocks. Public member search lives at `/people`.

#### `user_collections`
Trade matches: `open_to_trade` marks owned or for-sale copies a collector is willing to trade. The service-only `social_trade_matches(uuid)` RPC matches base GCD issues in both directions while enforcing profile privacy and blocks. The signed-in experience lives at `/matches`.

PK `id` (uuid). FKs: `user_id` → `auth.users`, `comic_id` → `comics.id`, plus a non-FK `gcd_issue_id` (int4) link.
Columns: `status`, `condition`, `grade_numeric` (numeric), `slab_company`, `slab_cert_number`, `notes`, `purchase_price` (numeric), `market_value` (numeric), `publisher`, `created_at`, `created_by`, `user_cover_url`, `auto_market_value` (numeric), `auto_market_value_at` (timestamptz), `auto_market_value_n` (int4).
- A row is either-or: `comic_id` set (local comic) OR `gcd_issue_id` set (GCD issue). Never both.
- `status` values seen: `owned`, `wishlist`, `for_sale`.
- `user_cover_url` — user-uploaded photo of their specific copy. Set via GradeEditor. Stored at `library/<collection_id>.<ext>` in `comic-covers` bucket.
- **Which version a copy is** (regular, newsstand, later printing, cover variant) is `gcd_issue_id` pointing at that GCD edition row, with `variant_label` set to the edition name (null for the regular edition). The library editor's Version picker (`src/components/CopyVersionPicker.js`, Nov 2026) lists the editions as cover tiles and reads barcodes by camera (`useBarcodeReader`) or typed digits; `POST /api/collection/version` makes the switch, clears a picked catalog cover (never the collector's photo) and refreshes a listed copy's listing. A barcode only names an issue when exactly one issue on file has it: the short 2-digit add-on repeats (07148602457605 is ASM #300 newsstand and ASM #51 from 2003). When a copy is still the regular edition but its own label names exactly one version (`suggestVersion()` in `src/lib/labelEdition.js`, words must match both ways), the editor asks "Is it the ...?" and only a tap moves it. "Pick your cover" in the same editor lists the unlabeled variant images (`unmatchedCovers()`, 98% of `cover_variants` have no caption); a tap saves one to `user_cover_url` and never replaces the collector's own photo. Rules and tests: `src/lib/copyVersion.js`, `npm run test:copy-version`.
- `auto_market_value` — median sold price from `market_comps` for this issue's grade bucket. Phase 2 wired via migration 0006. User-entered `market_value` overrides this in the UI.
- `auto_market_value_n` — sample size that fed the median. Surfaced in the library row tooltip ("auto, 5 sales") so users can judge confidence.

#### `comics` (user/local-contributed comics)
PK `id` (uuid). FKs: `series_id` → `series.id`, `created_by` → `auth.users.id`.
Columns: `series_title`, `issue_number`, `publisher`, `release_year` (int4), `variant_name`, `created_at`, `gcd_id` (int4 — when this user-comic was matched to a GCD issue).
- ~140 actual user-contributed rows. The rest were legacy GCD-ingest duplicates, deduped May 2026 via `scripts/dedupeComicsByContent.js`.
- `comic_details` (migration 0121) stores one ComicVine issue match per approved member-added book: dates, grouped creator roles, character names, story arc names, source URL and sync time. RLS exposes a row only while its comic is approved; service role is the only writer.
- Run the member-added cleanup in this order: `scripts/matchComicsToGcd.js`, then `scripts/linkComicsToGcd.js`, then `scripts/syncComicDetails.js`.
- `scripts/matchComicsToGcd.js` runs approved comics with no `gcd_id` through the same matcher as the collection importer. It is dry-run by default, accepts `--ids=`, skips matches that need collector confirmation, and only chooses a named variant when exactly one GCD edition has that name. Planning is in `scripts/lib/matchComicsToGcd.js`; tests run with `npm run test:match-comics-gcd`.
- `scripts/linkComicsToGcd.js` is the one-time collection relinker for approved comics with a verified `gcd_id`. It is dry-run by default and prints each member, book, source comic, and target GCD issue. `--apply` updates one `user_collections` row at a time with the same narrow shape as `/api/library/catalog-link`: set `gcd_issue_id`, null `comic_id`, and carry a comic cover only when the row has no personal cover. Grade fields and `variant_label` remain untouched, the existing database trigger syncs active listings, and destination collisions or open orders are skipped. Planning is in `scripts/lib/linkComicsToGcd.js`; tests run with `npm run test:link-comics-gcd`.
- `scripts/syncComicDetails.js` fills missing `comic_details` rows only for approved comics whose `gcd_id` is null. It is dry-run by default, accepts exact issue pins through `--map`, and never requests or stores ComicVine descriptions or decks. Volume discovery uses the ComicVine volumes endpoint with exact `name:` filters for both leading-`The` title forms, pages up to 500 results per form, and still requires exactly one title, publisher, and start-year match. Pure matching and shaping live in `scripts/lib/comicDetails.js`; tests run with `npm run test:comic-details`.
- `/comic/<uuid>` checks the comic's verified `gcd_id` on the server. When that `gcd_issues` row exists, it permanently redirects to `/issue/gcd-<gcd_id>`. `/comic/<uuid>/edit` remains the local editing route. Comics without a GCD link keep the member-added detail page.

#### `comic_covers` (user-submitted covers for `comics`)
PK `id` (uuid). FK `comic_id` → `comics.id`, `uploaded_by` → `auth.users.id`.
Columns: `image_path` (path inside `comic-covers` storage bucket), `is_official` (bool), `is_primary` (bool), `created_at`.

#### `series` (canonical, app-facing)
PK `id` (uuid). FK `publisher_id` → `publishers.id`. Bridge to GCD via `gcd_id` (int4).
Columns: `title`, `created_at`, `cv_publisher`, `issue_count_cached`, `year_start_cached`, `year_end_cached`, `resolved_publisher_cached`, `featured_cover_path_cached`, `search_refreshed_at`, `title_normalized`, `comicvine_volume_id` (migration 0022).
- The `*_cached` columns are refreshed by `scripts/refreshSeriesSearchCache.js`. **Last full pass (May 21, 2026): 217,663 series; 85.5% have `year_start_cached`, 2.6% have `featured_cover_path_cached`.**
- Year coverage jumped from 79.4% → 85.5% by falling back to `gcd_issues.key_date` when `publication_date` is null. Remaining 14.5% are genuinely undated in GCD.
- Cover-coverage ceiling is the source data. `canonical_covers` is ~119.6k rows (verified live 2026-09-18; the older "~63k" figure was a May-2026 reading) but covers concentrate on a small set of distinct titles. Raising coverage means more ComicVine ingest under the 200/hour budget, NOT script changes.
- **Pagination bug fix (May 19, 2026):** the `canonical_covers` fetch inside `processBatch()` was missing `.range()` pagination. PostgREST silently capped responses at 1000 rows per batch, so cover-heavy titles ("The Amazing Spider-Man" alone has 917 rows) got truncated and the matcher saw a partial pool. Bug + fix in [scripts/refreshSeriesSearchCache.js:261-291](scripts/refreshSeriesSearchCache.js#L261-L291). After fix: 2.4% → 2.6%, modest because the truncation wasn't as systematic as feared.
- **`featured_cover_path_cached` is unique per series row. Do not reintroduce title-string pooling (Sept 20, 2026).** The featured-cover candidate pool used to be a raw `.in("series_title", …)` match, so every same-titled volume competed for the same covers. Live measurement before the fix: 1,461 storage_paths were cached on more than one series row, covering 5,365 of the 9,074 rows that had a cover at all (worst: 32 rows on one Tarzan cover, 29 Batman, 12 X-O Manowar). The pool is now scoped by attribution — Tier 1 `canonical_covers.series_gcd_id == series.gcd_id`, Tier 2 `canonical_covers.comicvine_volume_id == series.comicvine_volume_id`, Tier 3 title match restricted to covers whose `series_gcd_id IS NULL`. Tiers 1/2 are volume-exact so they carry no year threshold; Tier 3 keeps ±10 years. After: 7,550 series, 7,550 distinct paths, zero duplicates.
- **The invariant is enforced by `reconcileDuplicateFeaturedCovers()`, not by in-memory state.** An earlier attempt hardened the per-title `claimed` set inside `processBatch()` into a hard exclusion and still shipped the 12-way X-O Manowar collision, because that set only spans one batch of 100 and `--force` orders by UUID — same-title siblings scatter across ~2,000 batches. The reconciliation pass reads the whole table's final committed state, picks one winner per contested path, and nulls the rest. It runs after every pass and standalone via `--reconcile-only`. A partial unique index was rejected: per-row UPDATEs would fail mid-run and leave rows at their **stale** value rather than null.
- **Verify matcher changes with `--only-ids-file=<path>`, not `--only-ids=`.** The previous fix passed verification on 46 rows via `--only-ids`, which fit in a single batch and so could not exercise the cross-batch bug it was meant to fix. `--only-ids-file` chunks an arbitrarily long id list across batches; ~14k series is the population with any cover data at all, and runs in ~100 minutes vs ~6h for the full 207k pass.
- **Variant dedupe (Phase 1):** `issue_count_cached` collapses `1`, `1 [Newsstand]`, `1 [Variant Cover]` to a single base issue via `baseIssueNumber()`. Proper variant *schema* (variant_of_gcd_id, variant_name, variant_type) deferred until variant ingestion sources are settled.
- **Series search is `search_series_by_relevance_v2` (migration 0064, Oct 13, 2026); v1 was dropped in 0065.** v1 seq-scanned all ~209k series on every broad search (its OR'd multi-word branch can't use an index: "batman" 7.1 s quiet, 40-55 s under load). v2 unions two trigram-index lookups with the same eligibility, relevance, sort and typo fallback; verified same rows/order modulo ties. All callers go through `searchSeriesRpc()` in `src/lib/searchRpc.js`. Series card covers (`resolveSeriesCovers`) resolve in prefixes of the pick order (#1s, first 12, rest), not every issue at once. **Each term's full ranked result lives in `search_term_cache` (migration 0068, Oct 14, 2026)** via `cachedSearchTerm()` (`src/lib/searchTermCache.js`): served from the row, refreshed in the background (`after()`) once older than 10 min, computed in the request only when no row exists, never stored when degraded; until 0068 exists it falls back to the old `unstable_cache`. Signed-in comics searches use the shared result plus the viewer's own pending books. **Search reads the stored pick from `series.card_cover_path` (migration 0067, Oct 14, 2026)** through `resolveSeriesCardCovers()` (`src/lib/catalog/seriesCardCovers.js`): one `claim_series_card_covers` RPC returns stored picks and claims the misses, only misses go through the resolver, and `save_series_card_covers` stores them (including "no cover" as checked + null path) only if `card_cover_version` didn't move. Triggers on `canonical_covers`, `gcd_issues`, `series` and `gcd_series` clear picks when their inputs change, so cover ingest, relink/repair scripts and SQL pastes need no extra step. If you change the resolver's matching tiers, update the trigger keys in 0067 to match (they mirror tiers 1-3 + sibling). Bulk writes to those tables now do a few indexed lookups per row in the trigger. `scripts/precomputeSeriesCardCovers.js` (dry run default, `--apply`) warms broad terms; without the migration the route falls back to resolving every card as before. Behaviour below (from 0038) is unchanged in v2.
- **Series search migration 0038:** the search RPC accepts lowercase words with spaces, derives the compact form internally, matches exact/prefix/substring first, then all significant words in any order, and only uses pg_trgm typo matching when those tiers return fewer than 20 rows. Stopwords are `a`, `an`, `and`, `of`, and `the`. Both search routes retry the legacy compact RPC input when the spaced call returns no rows, so ordinary searches keep working during deployment. Apply 0038 before relying on missing-word or typo behavior.

#### `gcd_series` (raw GCD mirror)
PK `gcd_id` (int4). FK `publisher_gcd_id` → `gcd_publishers.gcd_id`.
Columns: `name`, `sort_name`, `year_began`, `year_ended`.
- `scripts/discoverGcdSeries.js` creates missing mirror and app rows directly from 50-row GCD list pages. It also creates provisional `gcd_issues` rows from `active_issues` and `issue_descriptors`; dates and titles stay null until an issue-detail refresh. The search cache falls back to `gcd_series.year_began/year_ended` when those dates are null.

#### `gcd_issues`
PK `gcd_id` (int4). FK `series_gcd_id` → `series.gcd_id` AND `gcd_series.gcd_id`. `publisher_gcd_id` is **not** a `gcd_publishers` id for most rows: the original import stored GCD's indicia publisher id (a different id space). Never read it as a publisher; use `gcd_series.publisher_gcd_id`.
Columns: `issue_number`, `title`, `publication_date`, `key_date`.
- `publication_date` is null on ~65% of rows. `key_date` (GCD's sortable approximation) fills most of that gap — use `bestYearFor(row)` helper, never raw `parseYear(publication_date)`.

#### `gcd_publishers`
PK `gcd_id` (int4). Columns: `name`, `country`, `year_began`, `year_ended`, `synced_at`. `scripts/syncGcdPublishers.js` incrementally mirrors the live GCD publisher API with a committed page cursor. Publisher IDs must come from each API row's `api_url`; never infer them from page position.

`series.us_market` is true when the linked GCD series publisher is US or Canada, except the explicit French-Canadian reprint-house exclusions in `src/lib/usMarket.js`, or when `resolved_publisher_cached` remains in `US_PUBLISHER_ALLOWLIST`. Search uses `us_market OR allowlist`, so the allowlist remains a compatibility path and existing visible series do not disappear.

#### `publishers` (canonical publishers used by `series.publisher_id`)
PK `id` (uuid). Columns: `name`, `created_at`, `gcd_id` (int4 — bridge to `gcd_publishers`).

#### `canonical_covers` (ComicVine + GCD-sourced canonical issue covers)
PK `id` (uuid). Columns: `source`, `source_issue_url`, `external_issue_id`, `series_title`, `issue_title`, `issue_number`, `publisher`, `cover_date`, `in_store_date`, `description`, `original_cover_url`, `storage_path` (inside `canonical-covers` storage bucket), `comicvine_volume_id` (uuid), `series_year` (int4), `created_at`.
- Indexes: `series_gcd_id` (migration 0009), `gcd_issue_id` (0018), and `(series_title, id)` (**0027, applied 2026-09-18**). That last one exists because `series_title` was unindexed while being the column `refreshSeriesSearchCache.js` filters on, which made `cover-ingest.yml` and `weekly-refresh.yml` fail intermittently with Postgres `57014` statement timeouts as the table grew. Composite rather than `series_title` alone so the query's `ORDER BY id` is served by the index instead of sorting matched rows. **If you add a query that filters `canonical_covers` by a new column, check it's indexed** — at this table size an unindexed filter is a scan, and the symptom shows up as a red workflow, not a slow page.
- Lookup is by `(series_title, issue_number)` — there's no FK to `series` or `gcd_issues`. Mismatched titles are a real failure mode; the matcher in `/api/series/[id]` applies a year-span tolerance to prevent cross-volume bleed (e.g. 2022 cover landing on 1993 Robin #1).

#### `cover_variants` (shipped 2026-08-05 — migration `0020_cover_variants.sql`)
PK `id` (uuid). FK `canonical_cover_id` → `canonical_covers.id`, loose `gcd_issue_id` (nullable, same reasoning as `market_comps`).
Columns: `source` ('comicvine'), `source_image_id`, `original_url`, `storage_path`, `caption`, `image_tags`, `sort_order`, `created_at`.
- Populated by `comicvine_api_to_supabase.py` from ComicVine's `associated_images` field on the same bulk issue-list call the ingester already makes — no extra API cost. Read by `src/app/api/issues/[id]/route.js`.
- **`caption`/`image_tags` are not reliable variant labels** — ComicVine returns `caption: null` and a bucket-name `image_tags: "All Images"` for most issues. Any variant-picker UI needs to work as a grid of unlabeled thumbnails, not a labeled dropdown. See `docs/variant-and-collected-editions-spec.md`.
- This corrects the roadmap below, which still listed proper variant schema as deferred/future work as of this writing — the schema and ingestion-time population are done.
- **Issue-page cover strip is wired to editions (Nov 2026).** `src/lib/variantCovers.js` attaches each image to at most one GCD edition: exact non-base `gcd_issue_id`, else every distinctive word of the edition name appears in the caption and exactly one edition qualifies. An attached image navigates to `?edition=` so price, barcode, credits, Versions selection and PriceCharting values follow; an unattached one only swaps the picture and says so. `mergeEditionContents()` keeps the base issue's interior credits when GCD indexed a variant with only its cover. Tests: `npm run test:variant-covers`.

#### `blog_comments`
PK `id` (uuid). FKs `user_id` → `auth.users.id`, `post_id` → blog posts table.
Columns: `content`, `created_at`.

#### `market_comps` (shipped May 20, 2026 — migration 0006)
PK `id` (uuid). FK: loose `gcd_issue_id` (nullable — eBay titles don't always match a known issue, we still capture the row for review).
Columns: `grade_bucket` (text, NOT NULL — output of `gradeBucket()`), `slab_company`, `grade_numeric` (numeric 3,1), `condition_label`, `sold_price` (numeric 10,2 NOT NULL), `sold_currency` (default 'USD'), `sold_date` (date NOT NULL), `source` (text NOT NULL — 'ebay' / 'heritage' / future), `external_listing_id` (text NOT NULL — dedup key), `listing_url`, `listing_title`, `fetched_at`, `created_at`.
- Unique index on `(source, external_listing_id, gcd_issue_id)` (migration 0033, 2026-10-05; was `(source, external_listing_id)`). Refetching the same listing for the same issue UPSERTs; the same listing can be a comp for two issues (near-duplicate GCD series), which the old key bounced between them.
- Hot-path index on `(gcd_issue_id, grade_bucket, sold_date DESC)` for median lookups over last 90 days.
- **No longer empty, but not real sold comps yet** (corrected 2026-08-29 — this doc previously said "currently empty," which was stale). Live count: 6,054 rows as of this writing, 100% `source = 'ebay-listed'` — active ASKING prices via eBay's Browse API (the interim fallback `getMarketValue()` already anticipated, see its comment on `comp_source`), not sold prices from the still-pending Insights API. Treat `auto_market_value` derived from these as a real-but-weaker signal (a listing price, not a confirmed sale) until `source = 'ebay'` rows actually land.

#### `collection_value_history` (shipped 2026-08-29 — migration 0025)
PK `id` (uuid). FK `user_id` → `auth.users.id`.
Columns: `snapshot_date` (date), `total_value` (numeric 12,2), `owned_count` (int4), `created_at`.
- Unique on `(user_id, snapshot_date)` — one row per user per calendar day, upserted by `scripts/snapshotCollectionValue.js` on a 6-hour schedule (`.github/workflows/snapshot-collection-value.yml`). Re-running the same day just keeps that day's row current.
- Values come from `valueCopy()` in `src/lib/copyValue.js` (via `scripts/lib/collectionValues.js`), the same function `src/lib/marketValue.js` uses, imported by relative path. There is no second copy to keep in sync.
- RLS: owner-only `SELECT` for now. Written only via the service-role key (bypasses RLS), so no write policy needed.
- Feeds the value-over-time chart on `/library` (free for everyone since 2026-10-07) (`src/components/ValueHistoryChart.js`, shipped 2026-10-02; helpers + tests in `src/lib/valueHistory.js`). The chart reads rows client-side under the owner-only RLS policy and ends the line on the live library value. Snapshots include books listed for sale (`OWNED_STATUSES`). The table has to run for a while before that graph is worth showing; there's no way to backfill history, so this started running before the UI that will consume it.

#### `listings` + `marketplace_listings` view (Marketplace v2 Phase 0, migration 0031)

Core transaction tables `orders` and `marketplace_audit_log` are defined in migration 0066. Seller accounts are in 0068, Stripe events and payouts in 0070, order threads plus transactional email claims in 0071, and `order_feedback` plus seller ratings in 0072. Feedback writes use `order_leave_feedback`; public rating reads use `mkt_seller_rating` and batched `mkt_seller_ratings`; `mkt_feedback_sweep` applies timed standing checks. Allowlisted users use `/orders` and `/orders/[id]`; order APIs include `GET /api/orders`, `GET /api/orders/[id]`, `POST /api/orders/[id]/ship`, `POST /api/orders/[id]/confirm-delivery`, `POST /api/orders/[id]/cancel`, `POST /api/orders/[id]/feedback`, and `GET /api/orders/[id]/messages`.
One row per listed copy. FKs `seller_id` → `auth.users`, `collection_id` → `user_collections` (cascade); `gcd_issue_id` required. Status `draft|active|reserved|sold|withdrawn|removed`; partial unique index allows one draft/active/reserved listing per collection row, so unlist/relist keeps withdrawn history.
- Snapshot columns (`series_title`, `issue_number`, `release_year`, `publisher`, `variant_label`, `cover_path`) mean browse never hydrates. The `user_collections_sync_listing` trigger creates/withdraws listings when the library flips `status` to/from `for_sale` (and keeps grade fields in step), filling the snapshot from SQL. `refreshListingSnapshots()` in `src/lib/marketplace.js` then sets the cover + master publisher (cover matching only exists in JS) and stamps `snapshot_refreshed_at`. It runs from `POST /api/listings/sync` (the library calls it after a sale toggle) and before every uncached marketplace read.
- The trigger swallows its own errors (logs a warning) so a marketplace bug can never block a library edit. Reserved listings are left alone by the trigger.
- RLS: public select of active/reserved listings from public sellers (`username` set, `is_public`/`show_for_sale` not false); sellers see their own. **No write policies**: only the trigger and the service role write.
- `marketplace_listings` view = active listings from visible sellers + `seller_username` + the copy's `market_value`/`auto_market_value`. `getListings()`/`getListingsForIssue()` read it, cached under tag `listings` (`revalidateListings()` expires it). `getListings()` keeps the whole list ten minutes (Dec 22, 2026; it was two, and steady traffic rebuilt it about 40 times an hour), and asks `mkt_listing_checkout_block` only about priced listings whose seller finished Stripe setup and isn't limited or suspended (`checkoutCandidates()` in `src/lib/checkoutPrefilter.js`): the RPC refuses every other one on its first check. Replayed on live data: 106 calls instead of 436, the same 104 Buy now listings.
- `/marketplace` UI (`src/components/MarketplaceBrowser.js`) is Discogs-style: a landing page of shelves (just listed, most wanted = listed issues on the most wantlists, most valuable, publishers, top sellers) and, once you search or filter, a facet sidebar with live counts + one-row-per-copy list + 25-per-page pagination. All state is in the URL. Filtering/sorting runs client-side over `getListings()` via pure helpers in `src/lib/marketplaceFacets.js` (tested); fine at beta scale, moves to SQL in Phase 3. Since 2026-11-20 each listing also carries its PriceCharting guide value at its grade (`l.guide`, always linked), key-issue reason, privacy-filtered have/want counts from `issue_base_stats` (shown at 3+), seller rating and sales, and Buy now eligibility (`mkt_listing_checkout_block`, priced listings only); browse rows are Discogs sell-list style and the landing adds Buy now / Under guide / Key issues rails and a trust strip whose copy lives in `TRUST_POINTS` (`src/lib/marketplaceDeals.js`) and must stay true to the Terms.
- Sellers edit price/shipping/offers/condition notes/restored/signed via `PATCH /api/listings/[id]` (owner + draft/active only; rules in `src/lib/listingEdit.js`, tested), from the library's "Set price" / "Listed at $X" button (`src/components/ListingEditor.js`).
- **Sales and bulk prices (Dec 17, 2026, Tony: a couple of weeks on sale, a Black Friday sale, "send that message").** The library's For sale tab has a Prices and sales panel (`src/components/PricesAndSales.js`; rules and tests in `src/lib/sellerSales.js`, `npm run test:seller-sales`). Change prices applies one rule to all or picked listings (lower or raise by a percent, a percent of the value shown in the library, one price, shipping for all) with a before/after preview, saved by `POST /api/listings/bulk-price`, which re-checks ownership and limits and won't reprice a book that is in a live sale. Run a sale (`POST /api/sales`, `DELETE /api/sales/[id]`) sets a name, 5 to 90% off and a window of up to 60 days, now or on a date, over every priced listing or a picked set, one open sale per seller. Migration 0126 adds `seller_sales`, `listings.sale_id` and `regular_price_cents`: `mkt_sale_start` copies each price to `regular_price_cents` and lowers `price_cents` (never under $1), `mkt_sale_end` puts it back except on sold books, so checkout and payouts read `price_cents` as before. `scripts/marketplaceSweep.js` calls `mkt_sales_sweep()` every 15 minutes to start and end due sales. `marketplace_listings` carries `regular_price_cents`, `sale_name` and `sale_ends_at` while a sale is live, so browse rows, cards and the listing page show the old price struck through and "Black Friday sale, ends Dec 1". A price changed by hand during a sale takes that book out of it. When a sale goes live, `announceSale()` (`src/lib/sellerSalesServer.js`) writes one `seller_sale` notification to each follower and each member with one of its books on their wantlist (never the seller, never across a block, a public seller only), at most one announced sale per seller per 7 days, linking `/marketplace?q=<username>`. Until 0126 is applied the sale button stays hidden, the sweep step logs that it skipped, and every read falls back to the old columns (Postgres 42703).
- Also in 0031, unused until later phases: `listing_photos`, `user_blocks` (users manage their own), `reports` (read own; filed via a server route in Phase 2). Plan: `docs/marketplace-v2-build-brief.md`.

### Storage buckets
- `comic-covers` — user-submitted covers via `comic_covers.image_path`. Also where per-library-item user photos will live (under `library/<collection_id>.<ext>` once the migration lands).
- `canonical-covers` — ComicVine + GCD-sourced covers via `canonical_covers.storage_path`. Never draw them into grids (use `cover-thumbs`). Stored originals are capped at 1600 px tall: the ingester's `shrink_cover_bytes` re-encodes anything over 1 MB on upload, and `scripts/shrinkCoverStorage.js` did the same to the existing bucket on 2026-10-01 (it was 150 GB on a 100 GB plan) after deleting 23k files nothing referenced. Supabase file storage is the plan limit to watch; check it on the org Usage page.
- `cover-thumbs` (public, added 2026-10-01) — 400px WebP of each canonical cover at `w400/<storage_path>.webp`, one-year cache. Any grid, search result, shelf or carousel must wrap its cover URL in `coverThumb()` (`src/lib/coverThumb.js`); `CoverThumbFallback` (mounted in the root layout) swaps a missing thumb back to the original. The ingester writes a thumb with every new cover; `scripts/buildCoverThumbs.js` backfills. Detail pages (issue, comic) still show originals.

- `listing-photo-originals` (private, added 2026-10-02) and `listing-photos` (public, WebP only). Seller photos of an exact copy: the browser uploads to originals through a one-time signed URL (`POST /api/listings/photos/upload-url`), then `POST /api/listings/photos/process` re-encodes with sharp (EXIF rotation applied, ALL metadata incl. GPS dropped, 1600px long edge WebP q80 + 400px thumb) to `l/<owner>/<collection_id>/<photo_id>[.thumb].webp` (never reused, one-year cache) and deletes the original. Rows in `listing_photos` key on `collection_id` (photos belong to the copy). Caps: 10 per copy, 200 per user, 50 per day, 15 MB per upload (`src/lib/listingPhotos.js`). Buckets created by `scripts/createListingPhotoBuckets.js`. HEIC isn't decodable by sharp; iPhone browsers convert to JPEG on upload. `listing-photo-cleanup.yml` runs `scripts/cleanupListingPhotos.js --apply` nightly (07:30 UTC): deletes originals older than 24h and public files no `listing_photos` row references (deleted collection rows cascade the rows, not the files) after a 1h grace. Rules in `scripts/lib/photoCleanupPlan.js` (tested).

### Per-Collection-Item Fields (already in DB, surface in UI)
| Column | Description |
|---|---|
| `condition` | Raw grade label (VF, NM, FN, etc.) |
| `grade_numeric` | CGC/CBCS numeric grade (0.5–10.0) |
| `slab_company` | CGC, CBCS, or PGX |
| `slab_cert_number` | Links to live CGC/CBCS registry lookup |
| `notes` | Freeform per-issue collector notes |
| `purchase_price` | What the user paid (numeric) |
| `market_value` | Self-reported current value (numeric). Phase 2: becomes user override on top of eBay-comp-derived `auto_market_value`. |

---

## Domain Vocabulary

Always use these terms correctly in code, comments, and UI copy:

| Term | Meaning |
|---|---|
| **Key issue** | High-value comic (first appearances, deaths, origins, etc.) |
| **Newsstand** | Barcode variant sold at newsstands; commands different (often higher) value than direct |
| **Direct edition** | Sold through comic shops; the more common variant |
| **Raw** | Ungraded comic, not in a slab |
| **Slabbed** | Professionally graded and sealed by CGC, CBCS, or PGX |
| **Grade** | Numeric (0.5–10.0 CGC scale) or label (VF, NM, GD, etc.) |
| **Slab cert number** | Unique ID linking to CGC/CBCS live population registry |
| **Run** | The complete set of issues in a series |
| **Story arc** | A named multi-issue narrative within a series |
| **Variant** | Alternate cover or print of the same issue number |
| **Pop report / Census** | CGC data showing how many copies graded at each grade level |
| **Comps** | Recently sold comparable listings used to estimate market value |

---

## Subscription Tiers

| Tier | Price | Notes |
|---|---|---|
| **Free** | $0 | Basic collection tracking, search, public profile. No export. |
| **Supporter** (Patreon) | $3/mo | Badge, Discord access, behind-the-scenes updates |
| **Collector Beta** (Patreon) | $8/mo | Early feature access, feature voting, beta previews |
| **Founding Collector** (Patreon) | $20/mo | Limited tier. Permanent badge, name on founders page, roadmap access |
| **Collector Pro** (in-app) | Sales closed | No memberships are for sale until the Founding 100 fill. `MEMBERSHIP_SALES_OPEN` in `src/lib/membershipSales.js` restores the paid page, checkout, and sales prompts when set to `true`; write the Collector Pro page before launch. |
| **Legacy Pro access** | Not sold | Founders, comped users, and admin keep their existing Pro membership and badge. |
| **Vault** (in-app) | $18/mo | PDF reports, private sharing link, priority marketplace placement. **Phase 2.** |
| **Verified Collector badge** | $10 one-time | Links CGC registry to profile. Marketplace credential. |

**Marketplace fee:** 8% of item price plus shipping; Founding Collectors pay 5% for life. The seller's rate is chosen at order creation and stored on the order. Source of truth: `mkt_fee_config()`, `FEE_CONFIG` in `src/lib/orders.js`, and migration `scripts/migrations/0122_founder_fee_rate.sql`.

Patreon Founding Collectors get grandfathered Pro status in-app via `is_founding_collector` short-circuit (planned alongside Stripe wiring).

---

## Feature Roadmap

### Phase 1 — Stabilize ✅ COMPLETE (May 2026)
- [x] Fix `/api/comics/[id]/route.js` (was a React component, not an API handler)
- [x] Fix comic detail page (was fetching 500 records to find one)
- [x] Upgrade SearchPageClient (dynamic publisher filters, skeleton loading)
- [x] Fix column name mismatches (`grade_num` → `grade_numeric`, `slab_comp` → `slab_company`)
- [x] Align `gcd_issue_id` integer handling across LibraryContext
- [x] Surface `gcd_series.publisher_gcd_id` as series-level publisher candidate
- [x] Error boundaries (`app/error.js`, `app/global-error.js`, `app/not-found.js`)
- [x] Profile page Discogs-style overhaul (`/u/[username]`)
- [x] `/search` browse curated featured-series tiles (no more "Untitled #[nn]" garbage)
- [x] `comics` table garbage audit + 1.65M legacy-row dedupe (`scripts/dedupeComicsByContent.js`)
- [x] US-publisher allowlist applied to browse + typed search
- [x] Year-aware publisher resolution (pre-2000 trusts GCD's series publisher, modern trusts cv) replicated into cache refresh
- [x] Variant-aware issue count dedupe (`baseIssueNumber()` collapses bracketed/slash-year suffixes)
- [x] `key_date` fallback for year coverage — 79.4% → 85.5%
- [x] Cache refresh hardened with retry-on-57014 and cursor persistence (`scripts/.refresh-cursor`)
- [x] North Star alignment audit ([archive/2026-08-repo-cleanup/PHASE1_AUDIT.md](archive/2026-08-repo-cleanup/PHASE1_AUDIT.md) — archived 2026-08-03, Phase 1 is complete so this is a historical record, not a live checklist)

### Phase 2 — Revenue Engine ← CURRENT PHASE (no fixed target date — see header note above)

Three parallel tracks. Track C is what unblocks Stripe.

**Track A — Cover Ingestion (unblocks visual quality)**
- [x] GCD bulk dump audit — *dead path, Cloudflare blocks `files1.comics.org`*
- [x] Targeted ComicVine ingest via `gap-targets.json` / `gap-featured.json` — 21k+ covers added May 18-19
- [x] Cache truncation bug fix — coverage measurement is now accurate
- [x] Dual-mode gap generator (`scripts/generateCoverGapTargets.js --mode=depth|width|both`)
- [x] Rate-limit guard on ComicVine ingester (`--max-search-calls`, `--vol-sleep`, `RateLimited` exception)
- [x] Weekly GitHub Actions cache refresh + featured-gap regeneration
- [ ] User-upload UGC flow (Discogs's moat — Phase 3 priority)

**Track B — Valuation Pipeline (unblocks PDF credibility)**
- [x] `market_comps` table + `auto_market_value` columns on `user_collections` (migration 0006)
- [x] `gradeBucket()` + bucketing helpers
- [x] `getMarketValue()` + bulk variant with fallback chain
- [x] eBay listing-title parser (`src/lib/ebayTitleParser.js`)
- [x] `scripts/fetchEbayComps.js` scaffold with `--dry-run` verified end-to-end
- [x] `/api/library-hydrate` + library UI render `auto_market_value` when present
- [ ] Wire real eBay Marketplace Insights API call (blocked on user's account approval)
- [ ] First real backfill run + median calibration

**Track C — Convergence (depends on A and B)**
1. **Grading & Condition UI** — *largely shipped* via `GradeEditor` component. Inline editing on library items, grade badges, slabbed vs raw toggle, user cover photo upload. See [src/components/GradeEditor.js](src/components/GradeEditor.js).
2. **Insurance/Appraisal PDF Report** ← PRIMARY revenue feature. `/api/export/pdf` endpoint exists and is gated behind `isPro`. Layout quality TBD — needs design pass.
3. **Stripe + Pro Tier Launch** — Wired (`isPro` flag, `?upgrade=success/cancelled` banners, `/upgrade` page). Awaiting final polish + launch readiness.

### Homepage Featured Carousel (shipped May 21, 2026)

Curated [src/lib/featuredSeries.js](src/lib/featuredSeries.js) — ~79 entries across four tiers (current heat → recent classics → perennial icons → indie staples). Each entry resolves to an actual `series` row via `(title, publisher, prefer_year)`. `/api/comics` rotates the list weekly with a Mulberry32 PRNG seeded by ISO-week index — same view all week, fresh order every Monday. Tier 1 (current heat: Absolute Batman, Ultimate Spider-Man, etc.) always leads.

To regenerate against current taste: edit `featuredSeries.js` directly. Then run `npm run covers:gap-featured` to find which curated entries lack covers, then a targeted ComicVine ingest fills them in.

### Per-video YouTube links (shipped November 2026)

Every video gets its own short link, `comixcatalog.com/yt/<slug>`, listed in [src/lib/youtubeLinks.js](src/lib/youtubeLinks.js). Each is a temporary redirect to the page that video is about, tagged `utm_source=youtube&utm_medium=video&utm_campaign=yt-<slug>`, so a signup saves the video that sent it. An unlisted slug still lands on `/founding-collectors` with its tag. Never rename a slug that has been posted. Link issue pages by their canonical `/issue/gcd-<id>` address: `/issue/<id>` redirects there and the redirect drops the query string, which silently loses the tags. YouTube doesn't make links clickable in Shorts descriptions or comments, so on a Short the link is typed text and the clickable path is the Short's Related video.

### Auth UX (refactored May 21, 2026)

Three bugs fixed:
1. **Initial-session race in AuthContext** — `useEffect` now explicitly calls `supabase.auth.getSession()` on mount and feeds the result through the same `applySession()` handler the listener uses. Previously relied solely on `onAuthStateChange` firing INITIAL_SESSION, which dropped silently in certain timing scenarios.
2. **Dropdown identity always visible** — UserMenu now falls through to `user.email` if no profile.username exists. The bare "Account" fallback string is unreachable.
3. ~~**Switch Account affordance**~~ (removed Nov 24, 2026; sign out, then sign in) — new button between "Manage Pro" and "Sign out" that signs out and lands directly on `/login` via `window.location.href` (avoiding the `router.replace("/")` race that would otherwise send users to homepage).

**Avatar menu (trimmed Nov 24, 2026).** The menu holds only what has no other home: the name row (links to the member's public page, called their Showcase), Orders, Lists, Trade matches, Invite, Founding Collectors, Blog, Account settings, membership and Sign out. Library, Pull list, Collectors, Marketplace (shopping bag) and Inbox are header icons; Help lives in the footer; the blog is in both the footer and this menu (Tony, Dec 5, 2026: members never scroll to the footer); the first-visit guide reopens from the Help Center ("How ComixCatalog works"). Don't add a menu item for something that already has a header icon or footer link.

### Signup attribution (fixed November 2026)

First touch is recorded on every page by `captureAttribution` in [src/lib/attribution.js](src/lib/attribution.js), rides on the account as `user_metadata.signup_attribution`, and is written once to `profiles.signup_*` by `/api/attribution`. Every visit now gets a source: tagged links keep their tags; a referrer-only visit is classified from the host (`bing.com` is source=bing, medium=organic; `l.instagram.com` is instagram/social; anything unlisted is the host with medium=referral); `/join/<username>` and `?ref=` are source=invite, medium=referral, campaign=member-invite; a visit with neither is source=direct, medium=none. A null `signup_source` means nothing was recorded (an older account, or blocked storage). The source is derived in the browser and again in `sanitizeSavedAttribution`, so records saved before this code still get one. A later invite adds `ref` to an earlier first touch without taking its credit, so the inviter still gets the follow. `npm run test:attribution` walks full visits: land, browse, sign up on a later page.

### Pull list (shipped November 2026)

Collectors can follow catalog series from their series pages and use `/pull-list` to see issues as dated covers land in the catalog, grouped week by week. Resolved issues can be added to the collection or wantlist in one tap. "Coming soon" lists only issues with an exact future GCD on-sale date (`gcd_issue_details.on_sale_date`), never `gcd_issues.key_date`, which is usually the cover date about two months after the shops; the section hides when GCD has none. Alerts and cost totals are outside v1. Issue numbers resolve through `matchIssue`, which reads GCD's legacy "40 (340)" form. It also resolves positional forms such as `[6]` and treats a one-shot whose only base issue is `[nn]` as issue 1 when no real issue 1 exists. The live GCD refresh checks unmatched recent covers first and records variant/base fields plus issue details; series discovery first probes the GCD series ids just past our newest one (GCD's series list is sorted by name and has no ordering or name filter), then continues its alphabetical cursor walk.

### Getting around: library view and the run strip (Dec 17, 2026)

From a new member's notes (mr_o_bil). **Library view in the URL:** the library's tab, sort, search, publisher and page live in the address bar (`?tab=&sort=&q=&pub=&page=`, defaults left out, `src/lib/libraryViewState.js`), written with `window.history.replaceState`, so Back from an issue page lands on the same view. Before this they were component state: sort by Year oldest, open a book, remove it, press Back, and the list was A to Z on page 1. Following a link out of the list also saves the tapped link and its spot on screen in sessionStorage (`cc:library-scroll`, 30 minutes); coming back to the same view puts that link back in that spot, re-checking for 6 s because the value chart and stats above the list load later, and stops the moment the member scrolls. The restore must survive the effect running twice (React dev StrictMode) and a background refresh flipping the list's ready state. **Browse the run:** issue pages show `SeriesRunStrip` (`src/components/issue/SeriesRunStrip.js`) below the versions: every issue of the series as a swipeable cover strip with the current issue outlined, a slider to scrub the run and a "Go to #" box (closest number if there's no exact one). Data is `GET /api/series/<series uuid>/run`, the cached series payload trimmed to `{ id, n, year, cover thumb }` (`src/lib/seriesRun.js`, up to 2,000 issues). The slider only follows the strip after the member swipes, wheels or drags it, so a jump isn't overridden by scroll-snap. **At the top, pinned (Dec 22, 2026, mr_o_bil again):** the strip now sits right under the breadcrumb (`sticky` prop). Once scrolled past, it becomes one slim row of covers fixed just under the sticky site header (the header's height is measured, since it differs by screen). The slot it left keeps the full strip's height, so nothing below jumps. Tiles the viewer owns carry a gold check and wanted ones a blue dot, matched on the run's base ids, so a copy filed under a variant edition's own id marks only its own issue page. The cover carries the same answer: a ribbon reading "In your collection" (with the copy count), "You own the Newsstand" or "On your wantlist", so nobody scrolls to find out. **Library layout (Dec 22, 2026, Tony: "alpha navigation up top, with filters below"):** the left sidebar is gone. One filter row above the books (`src/components/library/LibraryFilterBar.js`: search, Publisher, Box, Decade, Grade, sort, List/Grid/By series) with clearable chips, then an A to Z bar (`LibraryAlphaBar.js`) shown only when sorted by title: a letter turns to the page holding its first book (or series, in By series) and scrolls it under the header, filtering nothing; titles sort and file ignoring a leading "The" (`titleSortKey()`, `jumpLetter()` in `src/lib/libraryFilters.js`). Decade and grade (slabbed, raw graded, no grade) are in the URL as `dec` and `grade`. Export, import, catalog linking, boxes and list/unlist everything sit under one Tools menu (`LibraryToolsMenu.js`). In Manage mode the stats tiles became one summary line with a Value chart toggle (Public preview keeps the strip visitors see), and the catalog-linking box shows only once started from Tools. Run progress, suggested collectors and insights moved under the list (`.library-insights`). Phones keep `LibraryMobileBar`'s filter sheet, which gained Decade and Grade. Tests: `npm run test:browse-nav`.

### Monday email: signups by source and the Instagram login (November 2026)

`scripts/weeklyTractionDigest.js` (`traction-digest.yml`, Mondays 13:00 UTC) adds "Signups by source" from [src/lib/signupSources.js](src/lib/signupSources.js): last 7 days and since Nov 3, with yt-*, vs-* and /s/ shop campaigns rolled up under YouTube, Instagram and Shop bookmarks, plus a count of accepted member invites. It also reports the Instagram login from [src/lib/instagramToken.js](src/lib/instagramToken.js), which flags an invalid token or one expiring within 10 days. The token check ignores `data_access_expires_at`: that window closed Oct 30, 2026 and the token still published on Nov 3. `gh workflow run traction-digest.yml -f dry_run=true` prints all of it to the run log without sending. **Books we already had (Dec 16, 2026, Tony asked for it):** the email also shows how many book requests settled in the last 7 days were already in the catalog (`catalog_requests.status = already_there`) against the week before, how many requests are still open, how many imported books the matcher couldn't place (`import_misses` not_found, once per member and book) and how many of those the AI second look found, plus any title two or more members couldn't import (`src/lib/catalogMisses.js`, tests in `npm run test:weekly-scoreboard`). Both counts are search and matcher misses, not catalog gaps (88 of the first 103 settled requests were already there), so the goal is for them to fall. `scripts/instagramPageTokenSwap.mjs` swaps a user token for the Page token; agents can't write GitHub secrets, so Tony runs it.

### Members pick covers (November 2026)

Books members own that have no cover and are not on ComicVine under the matched volume get candidate covers in `cover_candidates` (migration 0123): other ComicVine volumes the matcher missed and comic shop product images (Shopify storefront search on waltscomicshop.com, comics.forbiddenplanet.co.uk, captcancomics.ca, shopcomics.eu; ComicHub pages via og:image). `scripts/seedCoverCandidates.js --in=<books.json> [--apply]` loads them with 240px WebP thumbs at `cover-thumbs/candidates/`. Signed-in members answer at `/covers/pick` (`/api/covers/pick`, rules in `src/lib/coverPicks.js`, `npm run test:cover-picks`): only for issues they own; a pick is stored in `cover_picks` and, if the issue still has no cover, copied to `canonical-covers/picks/series-<id>/<gcd>-<candidate>.jpg` and added to `canonical_covers` with `match_confidence = member_pick` and no volume pin (so the volume repair job leaves it alone). "None of these" is a pick with no candidate. `cover-pick-email.yml` (manual, dry run unless apply) emails members with books waiting; it honours `email_tips` and `email_campaign_sends`. Undo a bad pick by deleting its `canonical_covers` row.

**Photo of my copy (Nov 30, 2026; own copy only since Dec 2, 2026).** A member's photo of their copy shows on that copy in their library (`user_cover_url`), never as the public cover: the public page keeps the sourced cover (Tony, 2026-12-02). `/covers/pick` lists, under "Add a photo of your copy", the member's books the site shows blank (asked of `/api/library-hydrate` via `blankOnSiteIds()`) that have no candidate or that they answered "None of these" for, minus books whose copy already shows a picture. `POST /api/covers/photo` takes a browser-resized JPEG (`src/lib/resizeImage.js`) plus `gcd_issue_id` and optionally `collection_id` (else the first copy with no photo, `pickPhotoCopy()`). Owners only. The photo is re-encoded (EXIF rotation applied, all metadata dropped, 1600px JPEG) and stored at `comic-covers/library/<collection_id>.jpg`, the same place the library editor's own upload goes. The button (`src/components/CoverPhotoShare.js`) shows wherever an owner meets a blank book whose copy has no picture yet: under the cover on the issue page and at the top of the library's copy editor (`GradeEditor` `shareCover`; the closed editor says "No cover yet. Add yours"). Both pages show the saved photo as the copy's cover at once. Between Nov 30 and Dec 2 the route made accepted photos public (`canonical_covers` rows with `source = member_photo`); the model check, daily limit and those helpers were removed with that.

### Book requests settled by barcode (Dec 3, 2026)

Book requests (`catalog_requests`, reviewed at /admin/review) are settled hourly by `scripts/generateRequestedGap.js` on the cover-ingest run. Before its title matching it runs `scripts/lib/resolveRequestBarcodes.js` over open requests with a typed barcode or a photo: the barcode is the request's own if it carries the 5-digit add-on, else read off the photo in Node (`scripts/lib/readPhotoBarcode.js`: sharp + zxing-wasm, whole photo then lower crops at 1x to 3x). When `gcd_issue_details.barcode` plus accepted `issue_printings.upc` name exactly one issue and the titles share a distinctive word (`pickBarcodeIssue()` in `src/lib/requestBarcode.js`), the request is linked (`already_there`, note `auto: barcode <code>`), the member is notified, and a book they had in hand (source scan or barcode) goes in their library as owned with its version label and their photo on that copy, never on the public cover. A main code alone, a 2-digit newsstand add-on, a barcode two GCD issues share, or a disagreeing title stays with Tony. Replayed on the 34 past requests with a barcode or photo: 7 settled, each the issue picked by hand, none wrong. The admin "waiting for review" line is deleted once the queue is empty, so Activity never shows a stale count. Tests: `npm run test:catalog-requests`.

### Finding books members already have (Dec 16, 2026)

Most book requests were for books already in the catalog (88 of the first 103 settled), typed the way the cover prints them. Issue search (`/api/search/comics`) now: keeps books filed with no number ("[nn]": one-shots, Free Comic Book Day books, trades), dropping only a blank number, and a one-shot answers "#1" when its series has no real #1 ("Tons of Strange" used to find nothing); matches either number of a Legacy-era issue ("17 (639)", `src/lib/searchIssueMatch.js`); lets a title ending in a start year pick that run, the way "vol 5" does, only when series search has a run of exactly that title starting that year ("uncanny x-men 2019 17"; "Spider-Man 2099" stays a title); and when the full name misses the asked-for issue, retries shorter cover-title names one at a time and adds only their exact issue matches ahead of the rest ("The Mighty Avengers 243" adds Avengers #243, also "Superman in Action Comics", "Batman: Legends of the Dark Knight", "Peter Parker, The Spectacular Spider-Man"; `coverTitleAlternates()` in `src/lib/searchCoverTitle.js`). A giveaway title gets no shortened names; its own name is tried only when the full name finds nothing, and only giveaway books count. The combined result is what `search_term_cache` stores, so cached terms pick this up on their next 10-minute refresh. The request form asks "Is this it?" before sending: `POST /api/catalog-requests/check` runs what was typed (and its shorter cover names) through `resolveImportRows()`, offers only an exact match that fits the typed year (`matchFitsYear()`, `src/lib/requestCheck.js`) and logs nothing to `import_misses`; the member can still send the request. Replayed on the 88 settled requests: 35 would have been offered the right book (29 the same issue, 6 the regular edition of their variant), none a wrong one. /scan lists five finding tips under the scanner; keep them true to how search works. Tests: `npm run test:search-query`, `npm run test:catalog-requests`.

### Your shelf and issue community counts (shipped November 2026)

Signed-in collectors land on Your shelf at `/`; `/api/shelf` supplies their value snapshot, collection counts, recent books, and runs close to complete. The nightly `issue-stats.yml` job refreshes privacy-filtered base-issue have, want, and for-sale counts in `issue_base_stats`; issue pages suppress every count below three. Since 2026-11-20 the shelf also loads `/api/shelf/hunt` (the viewer's wantlist with PriceCharting raw guide prices and any copy listed by another seller, matched on base issue, plus marketplace picks and stats from the cached `getListings()`), helpers in `src/lib/shelfHunt.js` (tested). The value card reads the latest `collection_value_history` row, so `snapshot-collection-value.yml` also runs after each PriceCharting refresh and both jobs are in the cron watchdog; its change line only compares snapshots from `VALUE_METHOD_SINCE` on.

### Collector feed (November 2026)

Your shelf shows a Collector feed under the wantlist, with Following and Everyone tabs (`src/components/shelf/CollectorFeed.js`, `GET /api/feed?scope=following|everyone`, signed in only). Events are grouped per member, kind and UTC day: added, wants (wantlist), listed (from `marketplace_listings`, with prices) and finished a run (every base issue of a series with 3+ issues, the same rule as the shelf’s "Runs complete"; the last add must fall in the 30-day window). Rules live in `src/lib/feed/feedEvents.js` (tested in `test:activity-feed`); reads in `src/lib/feed/loadFeed.js`. Each member’s events are cached five minutes keyed on their privacy flags, and both tabs merge those lists, so following someone costs nothing extra. Cache keys must not carry the 30-day window (Dec 22, 2026): it was passed in rounded to the hour, so every key changed on the hour and the whole feed rebuilt cold (4 s and up); the window start is now computed inside the cached functions (`sinceHour()`). The privacy gate is `isVisibleActivity` plus `isVisibleListing`; blocks are excluded both ways; test accounts and (in Everyone) the viewer are left out. Everyone finds active members with one discovery read per member, so it wants an RPC past a few hundred active members. Client fetches to `/api/feed` must not pass `cache: "no-store"`: the browser then sends `Cache-Control: no-cache` and the server skips its cache (13 s loads instead of under 1 s in testing).
### Badges: rarity and secret badges (November 2026)

The catalog is `src/lib/badges/catalog.js`; `POST /api/badges/sync` evaluates it from `buildBadgeStats()` and inserts newly earned rows into `user_badges` (earned badges are never taken away). Each badge on `/u/<name>/badges` shows the share of collectors who hold it, Steam style: `loadBadgeRarity()` in `src/lib/badges/server.js` (the `badge_rarity` view minus test accounts' badges, over profiles with a username minus test accounts, cached ten minutes; labels and the under-10% "Rare" tag in `src/lib/badges/rarity.js`). Badges with `secret: true` (group "Secret", diamond patch) show as "Secret badge" with a "?" until earned: `badgeForDisplay()` swaps in the placeholder, the sync route reports no progress for them and the toast never names the next one. Never name a secret badge in public copy. Members only get badges added to the catalog when they next sync; `node scripts/backfillBadges.js --apply` awards everyone at once (insert only). Tests: `npm run test:badges` (CI).


### Ratings and reviews (November 2026)

`issue_reviews` stores one 1 to 5 star rating and optional review per member and base GCD issue. Variants and newsstand editions share the base issue's reviews. Private members' ratings count in the aggregate, but their review rows and text never render publicly. Issue pages server-render reviews above Collectors and cache them under `issue:<base_gcd_issue_id>`; writes and deletes expire that tag. The Collector feed emits one `reviewed` or rating-only `rated` event per review.
### Email preferences, activity emails and the weekly digest (November 2026)

**At most two automatic emails per member per week** (`src/lib/emailCap.js`): activity summaries (at most one a week; `email_activity` is still stored as 'daily'), the digest and the nudges share the cap, counted from `notifications.emailed_at`, `email_campaign_sends` and `profiles.nudge*_sent_at`. Direct messages, purchases, account emails and opted-in Right away emails don't count. Any new automatic email must check it. The newsletter and the manual value email don't check it, so mind it before sending.

`notification_settings` (0046) gains `email_activity` ('instant' | 'daily' | 'off', default 'daily') and `email_weekly_digest` (default true) in migration 0116; a missing row means defaults (`prefsFromRow()` in `src/lib/emailPrefs.js`, which also builds both emails). The account page's Notifications card sets them. **Activity emails** cover the `notifications` rows (replies, @mentions, comments on your lists and reviews): "Right away" sends from `POST /api/comments` via `after()` (`src/lib/activityEmailSend.js`, at most one per member per 10 minutes, only when the Vercel env `ACTIVITY_EMAILS_LIVE` is "true"); `activity-emails.yml` (daily 14:30 UTC, `scripts/sendActivityEmails.js`) sends Daily summaries plus whatever Right away held back. Rows are claimed by setting `notifications.emailed_at` before sending and released if the send fails. **The weekly digest** (`weekly-digest.yml`, Sundays 15:00 UTC, `scripts/sendWeeklyDigest.js`) covers followed collectors' week (the feed's privacy rules via `feedItems()`: public profiles, blocks both ways, no test accounts), wantlist books another collector listed (matched on base issue), trade matches, unread activity and the collection value with the shelf's honest change (`valueChange()`); it sends only when something besides the value and trade matches is new, once per ISO week (`email_campaign_sends`, campaign `digest-YYYY-wNN`). Both workflows are dry runs on schedule until the repo variable `EMAILS_LIVE` is "true"; manual runs need "apply". One-click unsubscribe: `/unsubscribe/activity` and `/unsubscribe/digest`, scoped HMAC tokens (`src/lib/emailUnsubscribe.js`) so one link can't turn off another kind. Tests: `npm run test:email-prefs`.

### Collection value email (November 2026)

`value-email.yml` (manual only) runs `scripts/sendValueEmail.js`: each member with books and `email_tips` on gets their collection total and up to five most valuable books, every price linked to its PriceCharting page. Dry run unless `apply` is ticked; `only`, `min_value` and `campaign` inputs. Per-copy values come from `loadCopyValues()` in `scripts/lib/collectionValues.js`, the same code the nightly snapshot uses, so the email matches the shelf. `email_campaign_sends` (migration 0111) is claimed before each send, so one member gets one email per campaign. It runs in Actions because unsubscribe links must be signed with the production `EMAIL_UNSUBSCRIBE_SECRET`, which is not in `.env.local`. The `email_tips` toggle is labelled "Tips and collection updates".

### Member letters

`member-letter.yml` (manual only) runs `scripts/sendMemberLetter.js` for a Markdown file under `content/letters/`. Frontmatter selects `founders` or all username-bearing `members`, names the campaign, and supplies the subject and preheader. It is a dry run unless `apply` is ticked; `only` scopes the recipients, and `email_campaign_sends` is claimed before each Resend batch so one member gets one letter per campaign. The signed tips unsubscribe link and the shared reply-to address are added to every send.

### Founding claim reminder (December 2026)

An email signup claims a Founding Collector pass through one confirmation email (`POST /api/founding/status`, `founding_claim_tokens`); Google sign-ins get the pass at once. Of the first 38 email claims, 31 were confirmed, all within 3 hours, and none later. `founding-reminders.yml` (hourly, `scripts/sendFoundingReminders.js`) sends one reminder with a fresh link to a claim still unconfirmed a day after its only email (`foundingReminderDue()`: `sent_count` exactly 1, original link still inside its seven days) and sets `sent_count` to 2, so nobody gets a second reminder and a member who pressed resend gets none. It skips founders, inboxes that already hold a pass, and everything once 100 passes are claimed. It is an account email, outside the two-a-week cap. Dry run on schedule unless `EMAILS_LIVE` is "true"; on the cron watchdog. Tests: `npm run test:founding-claim`.

### Phase 3 — Daily Engagement (sequenced after Phase 2, no fixed date)
- Portfolio value tracking with over-time charts (Phase 2's `market_comps` snapshots feed this directly)
- Want list price alerts (email/push when threshold crossed)
- Collection intelligence ("You own 11 of 15 Uncanny X-Men key issues — here are the 4 you're missing")
- Run completion percentage / gamification
- Duplicate detection
- ~~Proper variant schema~~ — **shipped 2026-08-05**, see `cover_variants` table above. Remaining work is a user-facing variant-picker UI (grid of unlabeled thumbnails, per `docs/variant-and-collected-editions-spec.md`), not the schema/ingestion.

### Phase 4 — Marketplace Soft Launch (sequenced after Phase 3, no fixed date)
- Pro users only initially
- Verified grade badges on listings
- Seller reputation scores
- Stripe Connect for payouts
- In-app buyer/seller messaging (revival of the wallpapered-over inbox feature)

### Phase 5 — Scale (2027+)
- Open marketplace to all verified users
- CGC census/population data integration
- React Native mobile app
- PR push: comic news sites, YouTube collectors, CGC forums

---

## Strategic Posture

- **The dataset is the moat, not a product.** External API access is not a revenue track. GCD's CC BY-SA license, ComicVine's TOS, and eBay's redistribution prohibition all make a paid-API offering legally untenable. The combined dataset is most valuable as the exclusive foundation under ComixCatalog itself — same posture as Discogs.
- **Partnerships over API sales.** Trade data access for distribution (LCS POS integrations, grader partnerships, insurance/appraisal channel deals).
- **Cover coverage compounds via UGC.** Long-term, user uploads will dwarf any API-sourced cover library. Build that flow well in Phase 3.

---

## Engineering Reminders

### Comments and notifications (November 2026)

`comments` (migration 0114) hang off an issue (base gcd id as text), a list or a review, with one level of replies, soft delete (`deleted_at`; a deleted or blocked parent with replies shows as a placeholder) and a 15-minute edit window. Rules and tests: `src/lib/comments.js` (`npm run test:comments`); reads and target checks: `src/lib/commentsData.js`; routes `/api/comments` and `/api/comments/[id]` (100 per member per day, list or review owners can delete comments under their own). Issue and list pages server-render the signed-out thread so the text is in the HTML; issue comments are part of the cached issue data, so writes expire `issue:<base>`. Each new comment writes `notifications` rows (reply > mention > comment on your list or review, one per person, never across a block, never for a private list except to its owner); `/api/inbox-notifications` counts unread ones in the inbox badge and lists them as Activity on `/inbox`, and opening the inbox marks them read. The same table is meant for the notification bell (social plan step 8).

### Import: AI second look (November 2026)

The /switch importer sends rows the catalog matcher can't place to `POST /api/import/suggest`: Claude (`claude-opus-5-5`, low effort, structured output, same request shape as the cover scan) proposes a series title, the year that volume began and the issue number ("X-Men Vol. 2 #30" is X-Men 1991 #30, "ASM 300" is The Amazing Spider-Man 1963 #300). Every proposal runs back through `resolveImportRows()` (`src/lib/import/resolveRows.js`, the same matcher `/api/import/resolve` uses), so only a book that exists in the catalog comes back, as `suggested`; the collector confirms suggestions on the results screen before anything is imported. Low-confidence guesses are not tried. Only series, issue, publisher, year and variant go to the model, never grades, prices, certs or notes. 100 rows per call, 500 AI rows per member per UTC day. `import_misses` (migration 0115, service role only) logs every row the matcher missed (`not_found`) and each AI outcome (`ai_suggested`, `ai_pick`, `ai_no_match`, `ai_error`), which gives the real import miss rate and the daily count; if the table can't be read the route refuses rather than run uncapped. On 47 real rows (members' unlinked books plus shorthand) the matcher placed 25; the second look found 11 of the 20 left and 1 pick, and the rest were books the catalog doesn't have. Titles are also looked up with "versus"/"vs." swapped (`titleSpellings()`). An issue number carrying a cover letter ("01A", "300B", "4-C") that isn't found as written is resolved a second time with the bare number (`splitCoverLetter()`, `coverLetterRetries()`, `mergeCoverLetterResults()` in `src/lib/import/import.js`); a letter past A is saved as the copy's variant ("Cover B") unless the file has its own variant column (Dec 14, 2026: comicbob69's file wrote every modern book this way, and all 20 books he requested from the not-found list were already in the catalog). Pure helpers and tests: `src/lib/import/aiSuggest.js`, `npm run test:import`. **Other spellings (Dec 16, 2026, mr_o_bil: 39 of their misses were already in the catalog).** Only when the title as written places nothing, `resolveRows.js` also tries the indicia name (`commaTheAlias()`: "Peter Parker, The Spectacular Spider-Man" is The Spectacular Spider-Man) and the title without an inner "The" (`innerTheDropped()`: "Ben Reilly: The Scarlet Spider"), and a giveaway title (`giveawayTitle()`: "Free Comic Book Day 2024: Tons of Strange") is looked up among that year's one-book series whose name carries the same event and every word of the book (`closestGiveaways()` prefers the one named by exactly those words). `splitSeriesTitle()` drops "(Vol. 3)"; issue numbers are asked for in their own case ("20.NOW") and "½" reads as "1/2" (`importIssueNumber()`). A row with no issue number matches a US one-book series (trade, omnibus, one-shot) from its year, never while a longer US run of that title was coming out. Replayed on 361 past misses: 80 now match, 2 offer a pick, none wrong on review; 1,500 owned books resolve exactly as before.

### Blog cross-posting (November 2026)

Every blog post published from 2026-11-23 on is cross-posted by `blog-crosspost.yml` (hourly, `scripts/crossPostBlog.js`, rules and tests in `scripts/lib/blogCrossPost.js`, `npm run test:blog-crosspost`): its "New on the blog" card (`renderBrandCard`) to Instagram right away instead of waiting for the Friday brand slot (same ledger key `brand:blog:<slug>`, so the slot never repeats it), the same card to the Facebook Page with a clickable link, and an email to `REPORTS_NOTIFY_EMAIL` with the Patreon post ready to paste (Patreon's API can't create posts). Facebook posts through the Instagram Page token, which needs `pages_manage_posts`; until it has it Facebook is skipped and retried hourly for 7 days. Channels are recorded only when they succeed (`scripts/.instagram-posted.json`, `scripts/.blog-crossposted.json`), and the workflow shares instagram-post.yml's concurrency group because both write the Instagram ledger. The card (`scripts/lib/brandCard.js`, 1080x1350) uses the dark carousel style: near-black, gold spaced-capitals kicker, Big Shoulders headline ending on a gold phrase, the COMIXCATALOG / Catalog. Collect. Connect. footer, and the post's banner (the image line at the top of its content, `bannerUrl()`) across the top. Tony, 2026-12-07: the old navy square clashed with the feed.

### New post pop-up (December 2026)

`BlogReturnModal` (root layout) opens the newest blog post in a pop-up, once per browser, for someone who knew the site before the post went up and comes back after it (Tony, 2026-12-05). "Knew the site" is the earliest of the last visit (`cc:last-visit` in localStorage, read once per browser session), the first-touch attribution stamp (`cc:attribution`.ts) and the account's `created_at`; a first visit never sees it. Only posts published after `RETURN_MODAL_SINCE` and within 14 days qualify, and quiet pages (blog, sign-in and signup, /start, checkout, orders, admin, scan, switch, request) skip it until the visitor moves on. Rules and tests: `src/lib/blogReturn.js`, `npm run test:blog-return`. The post comes from `GET /api/blog/latest`, edge-cached 5 minutes, fetched at most once per browser session.

### Instagram Reels (December 2026)

Approved Shorts can be queued locally with `node scripts/queueReel.js <mp4> --key <key> --caption-file <txt> --apply`. The script checks MP4, vertical 9:16, under 90 seconds and under 50 MB (the Supabase upload limit; re-encode bigger Shorts at about 4 Mbps) when `ffprobe` is installed, uploads to the public `social-video` bucket, and appends `scripts/igReels/queue.json`. It is dry run unless `--apply` is present. `ig-reels.yml` posts the oldest due item on Monday, Wednesday and Saturday at 16:00 UTC (Friday belongs to the cover bot, and the shared one-post-a-day guard would block one of them), with a 16:30 retry slot, and records the queue item plus the shared Instagram ledger. Captions end with `comixcatalog.com/ig/<key>` (credited to Instagram as `vs-<key>`; `/yt` would credit YouTube) and "Full episode on YouTube: @comixcatalog". Before posting, `findPostedReel()` looks for that `/ig/<key>` link on the account's 25 most recent posts; if the Reel is already up it records it and stops, and if the check fails the run stops without posting (Dec 10, 2026: a run posted ep010-then, lost the push race that records it, and a late scheduled run posted it again). The posting workflows push their ledger commits through `scripts/pushWithRetry.sh` (six tries) for the same reason. Covers (Dec 13, 2026): without one Instagram shows the first frame, which on our Shorts is the empty background (both Witchblade Reels went up as a blank tile). `--cover <jpg>` uploads a 9:16 JPEG to `comic-covers/brand/reel-covers/<key>.jpg` (social-video only accepts MP4) and the queue entry's `cover_path` is sent as `cover_url`. A posted Reel's cover can't be changed through the API, only in the Instagram app. `npm run test:ig-reels` covers selection, dry run, timeout, ledger writes and the duplicate check and the cover.

### Private members page (November 2026)

`/u/<username>` renders on the server, which can't see who is viewing, so a private profile hands off to `PrivateProfileOwnerView` in the browser. The owner sees their own page; since Nov 24, 2026 Tony's accounts (`PRIVATE_MEMBER_VIEWER_IDS`) see any private member's full profile right there (Tony: "im not going to another page to another page to a profile"), the admin account after its two-factor code entered inline (`AdminMfaGate`), and `/api/public-profile` treats them like the owner (`private, no-store`). Everyone else sees "This collector's profile is private." `/admin/private-members` (linked from /admin) still lists them all: join date, last sign-in, signup source and every book. `PRIVATE_MEMBER_VIEWER_IDS` in `src/lib/admin.js` allows the admin account (two-factor still required, `requirePrivateMemberViewer()` in `src/lib/adminAuth.js`) and @test_tony, which gets nothing else from admin. The privacy policy promises private profiles leave public view, which this keeps.

### Lists (November 2026)

Curated lists use `collector_lists` and `collector_list_items`. Public URLs are `/u/<username>/lists/<slug>`; slugs stay stable after creation. Items always store the base issue in `base_gcd_issue_id`. Owners can see private lists, while everyone else can only see public lists owned by public profiles. Limits are 100 lists per member, 500 books per list, 100 characters per title, 1,000 per description, and 500 per item note.

### Boxes (Dec 2026)

Members' physical longboxes, mirrored in the library (migration 0127). `collection_boxes` holds each box (per-member `number`, `name`, optional `range_note` and `place`, and a 6-character `code` from an alphabet with no 0/O/1/I/L so a code written in marker can be typed back). A copy sits in at most one box through `user_collections.box_id`; a composite foreign key on `(box_id, user_id)` means a copy can only go in its owner's box, and deleting a box clears only `box_id`. Sale transfers insert explicit columns, so a box never follows a copy to its buyer. All box reads and writes go through service-role routes: `GET/POST /api/boxes`, `PATCH/DELETE /api/boxes/<id>`, `POST /api/boxes/move` (owned and for-sale copies only, up to 1,000 a call) and `GET /api/boxes/code/<code>`, which gives the owner the box and anyone else only the owner's username, never the name, range or place (a label can sit in someone's home). Free members get 5 boxes; founders, Collector+ and comped Pro get up to 500 (`boxLimitFor()`). A box's page is the library filtered to it (`/library?box=<id>`, the `box` key in `src/lib/libraryViewState.js`). `/library/boxes` manages them and `/library/boxes/print` prints black-and-white labels (letter sheet of ten 2 x 4 in labels, Avery 5163 layout, or one 4 x 6 in label per page for shipping-label printers) whose QR, drawn in the browser with `qrcode-generator`, opens `/b/<code>`. Strangers who scan one get a sign-up link tagged `utm_source=box-label`. `/b` takes a typed code. Rules and tests: `src/lib/boxes.js`, `npm run test:boxes`.

- **Activity and comic-add security:** `/api/activity` reads with the service role, so `src/lib/activityFeed.js` is the only privacy gate for the homepage feed (the shelf’s Collector feed reuses it through `src/lib/feed/feedEvents.js`); `POST /api/comics` derives `created_by` from the bearer token, never the form.
- **API routes must be API routes.** Don't let Next.js page/component patterns bleed into `/api/` handlers — this has burned us before.
- **Never fetch more records than needed.** The 500-record-to-find-one bug is fixed — don't reintroduce patterns like it.
- **PostgREST 1000-row cap is silent.** Any `.in()` or `.select()` without `.range()` will silently cap at 1000 rows. This bit us twice (`diagnoseIssuesData.js` and the cache-refresh canonical_covers fetch). Always paginate with `.range(from, from + PAGE - 1)` in a loop when you might exceed 1000 rows.
- **`runWithRetry()` returns `data` directly, NOT `{data, error}`.** Destructuring it as `{data, error} = await runWithRetry(...)` silently produces undefined and breaks downstream — that's how the pagination fix was botched the first time. See [scripts/refreshSeriesSearchCache.js:40-68](scripts/refreshSeriesSearchCache.js#L40-L68).
- **Year handling:** use `bestYearFor(row)` (publication_date → key_date fallback), never raw `parseYear(publication_date)`.
- **Publisher resolution:** prefer `series.resolved_publisher_cached` (year-aware, audited) over re-running `resolvePublisher()` on request. Re-resolving introduces the "1984 TMNT shows IDW" regression. Only re-resolve as a fallback when the cached value is null.
- **Issue dedupe:** use `baseIssueNumber()` to collapse variant suffixes when counting issues. Don't double-count `1`, `1 [Newsstand]`, `1 [Variant Cover]`.
- **`gcd_issue_id` is an integer.** Treat it consistently everywhere — no implicit string coercion.
- **Issue and search-series covers:** use `src/lib/catalog/covers.js`; search series must pick the resolved cover of their own #1 (or lowest covered issue), never trust `featured_cover_path_cached` directly. Resolution tiers are exact `gcd_issue_id`, volume-exact `series_gcd_id` + base issue number, then an exactly-one sibling match (normalized title variant, same base issue number, cover/key year ±1, compatible publisher family or unknown), then the guarded untagged-title fallback. New UI code must not query `canonical_covers` directly for a cover. A `match_confidence = member_photo` row (two from Nov 30 to Dec 2, 2026, kept as stand-ins by Tony) sorts after any other cover for the same issue, so a sourced cover replaces it the moment one lands.
- **User avatars:** The `public/avatars/` hero image set is legacy. The target is user-uploaded profile photos. Do not build new features that depend on the static avatar set.
- **`gcd_scraper_to_supabase.py` does NOT ingest GCD metadata.** It's a covers scraper hitting comics.org HTML. If you need to rebuild `gcd_issues` from source, that pipeline is not in the repo and must be rebuilt from a fresh GCD Postgres dump.
- **GoCollect is dead.** Do not write new code against any GoCollect endpoint. Valuation goes through eBay Browse API.
- **No external API as a product.** Internal use only. Don't build endpoint surfaces designed for third-party developer consumption.
- **Tailwind only** for styling. Config is in `tailwind.config.cjs`. No inline styles for layout.
- **Marketplace disputes:** migration 0073 owns refund and dispute records, chargeback reconciliation, order-level payout holds, dispute standing, and the aal2 admin order surfaces. Stripe refund IDs are the reconciliation key.
- **Marketplace returns and transfer reversals (migration 0128, Dec 2026):** refunds and chargebacks share one seller-owed figure (`mkt_order_seller_owed`: net minus the refund's prorated share), and `mkt_transfer_reversal_due` takes back from an already-paid seller only what is over that (`order_transfer_reversals`, retried by the sweep). A not-as-described claim opens an `order_returns` row; the seller approves it by uploading a prepaid return label (PDF, PNG or JPEG, 4 MB, magic bytes checked in `src/lib/returnLabel.js`) to the private `return-labels` bucket at `<order>/<return>.<ext>` with its carrier and tracking (Tony, 2026-12-22: the seller pays return shipping with a label, the buyer pays nothing). The buyer gets it from `GET /api/orders/<id>/return/label` (a 5-minute signed link, parties only; `label_path` never reaches the browser), taps "I shipped it", and the seller's receipt (or the sweep) refunds everything the buyer paid, `total_cents - refunded_cents`, tax included. An admin resolving a not-as-described dispute for the buyer closes any open return and refunds without one. `scripts/createReturnLabelBucket.js` creates the bucket once.
- **Marketplace fraud limits:** migration 0074 owns buyer checkout limits, off-platform payment flags, card-fingerprint self-dealing flags, and audited admin flag review. `order_create` is the authority for buyer limits.
- **`.env.local`** holds all secrets (Supabase, ComicVine, Stripe, eBay). Marketplace checkout uses `STRIPE_MKT_SECRET_KEY`, `MARKETPLACE_CHECKOUT`, and `MARKETPLACE_CHECKOUT_ALLOWLIST`. Never commit it.
- **GitHub Actions secrets** mirror `.env.local` for scheduled jobs. `weekly-refresh.yml` uses `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`; `gcd-issue-refresh.yml` also uses `COMICVINE_API_KEY` to identify recent-release series.
- **Python scripts in root** are data pipeline tools (ingestion, seeding, diagnostics) — not part of the Next.js app runtime. New scripts go in `scripts/` (Node).
- **`codebase.txt`** is a snapshot that may be stale — don't treat it as ground truth.
- **npm scripts for cover ops:** `covers:gap-featured` (curated gap list), `covers:gap-both` (depth + width modes), `covers:resolve-pins` (walks `needs_volume_id.json` for single-candidate ComicVine mismatches and pins `series.comicvine_volume_id`), `covers:refresh-cache` (full --force refresh), `covers:refresh-cache-test` (single-batch smoke test), `covers:weekly` (refresh + gap regen). The actual ComicVine ingest (`comicvine_api_to_supabase.py`) is automated via `.github/workflows/cover-ingest.yml` (hourly as of 2026-08-27, up from a once-a-week burst — see that file's header for why; GitHub's own schedule trigger has proven unreliable for it across 3 separate recurrences, so treat it as best-effort and check `gh run list --workflow=cover-ingest.yml` for the actual fired cadence rather than trusting the cron declaration alone) — `gap-priority.json`/`gap-featured.json` refresh via `weekly-refresh.yml`, `gap-width.json`/`gap-depth.json` also refresh there (fixed 2026-08-26 — they'd gone stale for 11 weeks with nothing regenerating them, the main reason coverage flatlined), and `gap-manual.json`/`gap-pinned.json` refresh via `gap-probe.yml`. **Retry backoff (added 2026-09-20):** targets the ingester can't resolve are kept out of `.ingest-done.json` on purpose so they stay retryable, but each `needs_volume_id.json` record now also carries `attempts`/`last_attempt_at`/`retry_after` and is skipped before a search call while inside its cooldown (1 → 3 → 7 → 14 → 30 days). Without it the unresolvable targets sat at the head of the queue and ate the entire per-lane `--max-search-calls` budget every hour — that's what killed the pipeline for ~26 hours on 2026-09-19 (three runs in a row reporting `search=30 volume=0 issues=0`). State is keyed on (name, publisher, year) in the backlog file, so it survives `gap-*.json` regeneration. `--ignore-backoff` forces a full re-attempt.
- **New-member cover lane (Nov 24, 2026):** from 04:00 to 12:59 UTC (10 PM-7 AM CT) `cover-ingest.yml` runs `generateUserCollectedGap.js --since-days=30 --out=gap-new-members.json` (books added to any collection or wantlist in the last 30 days whose issue has no cover, newest first, with `series_gcd_id`) and ingests it first: 60 searches, a 30-minute cap, no variant images. In an hour when it works 3 minutes or more, only the requested-book and new-release lanes run after it; otherwise every lane runs. The generator over-counts (title and number only): on Nov 24 it listed 1,771 uncovered books while the site showed 1,023 blank, and 577 of its 645 series were in the done ledger or retry-backoff. Many blanks are covers already stored with no series attached (`series_gcd_id` null), which ingest can't fix; 675 of those were linked that day, filling 190. `scripts/fileUnfiledCovers.js` (dry run default; rules and tests in `scripts/lib/unfiledCovers.js`) now does it once a night on the 11:00 UTC run, only for series where a member's book is blank on the live site, and never for a partly filed volume or an issue that already has a cover.
- **Blank-book lane (Nov 25, 2026):** on the 05, 07 and 09 UTC runs `cover-ingest.yml` runs `scripts/matchBlankBooks.js --apply` (40 ComicVine searches), then ingests `gap-blank.json` by volume id. It starts from members' books the live site shows blank, newest additions first, and compares GCD's own publisher (not `resolved_publisher_cached`, which is wrong on some series). Sure = title, publisher, year within one and issue count all agree. Near misses wait in `blank-volume-ledger.json` (`node scripts/matchBlankBooks.js --asks`); a yes or no goes in `blank-volume-answers.json` as `{"<gcd series id>": <volume id or 0>}`. It writes nothing to the database itself and gives a series three tries. Tests: `npm run test:pin-trust`.
- **Issue files in the sitemap:** the index lists `/sitemaps/issues-<n>.xml`, one per row of `sitemap_issue_chunks` (`src/lib/sitemapIssues.js`). Each file is one primary-key read, cached for a day. The index re-renders hourly and leaves the issue files out rather than failing if that table can't be read.
- **Run-completion covers (Oct 29, 2026):** `npm run covers:gap-runs` previews `gap-runs.json`; `gap-probe.yml` regenerates it daily and the hourly ingest consumes it. This lane re-queues partially covered US series (US only since Oct 31: foreign weeklies ate the lane while US runs sat in the 30-day done ledger) until they reach 90% coverage, fixing the old gap where only zero-cover or user-owned series returned to ingestion. It only queues a series whose majority ComicVine volume supplies 80%+ of its covers and belongs to no other series. Same day, `repairAllCoverSeriesLinks.js` got two tiebreaks for volumes it used to skip (1,769 of 1,773 on the 10-29 dry run): exact publisher match after normalization (`scripts/lib/publisherMatch.js`, no prefix matching, so Marvel UK and Panini editions stay apart) and title + publisher + start year at 60%+ overlap. On split runs (Speed Comics: Brookwood #1-11, Harvey #12-44, one ComicVine volume) a row stays on its current series when only that series has its number.
- **Trade covers (Oct 29, 2026):** trade/HC runs are linked to their work in `series_editions` (migration 0095, `scripts/buildSeriesEditions.js`, weekly). `scripts/matchTradeVolumes.js` (`covers:match-trades`, dry run default, `--out=<file>` for review) pins each uncovered trade run to its own ComicVine trade volume and appends it to `gap-pinned.json`; `.github/workflows/trade-volume-match.yml` runs it after each hourly cover ingest (GitHub's own cron is a backup: it fired only every 4-7 h), 150 requests at 4 s, and the ingest's pinned lane fetches the covers. It requires same title, a loose publisher match, start year within 1, a similar issue count, trade wording in the deck or the first 300 characters of the description (a monthly's description often lists its TPBs further down), and an agreeing format (TPB vs HC). Otherwise it skips. `trade-volume-ledger.json` skips titles checked in the last 30 days. Edition chips read `series.card_cover_path`; `precomputeSeriesCardCovers.js --editions` refills it on every matcher run and weekly (a new cover clears the stored pick). **Trade lane (Dec 14, 2026):** on that day 3,174 of 4,547 pinned US trade runs had no cover: the pinned lane gets about 18 volumes an hour and the trades sat scattered through `gap-pinned.json`. After each match run, `scripts/generateTradeGap.js` (rules and tests in `scripts/lib/tradeGap.js`, run by `npm run test:trade-volume-match`) writes `gap-trades.json`: pinned collected editions with no cover, member-owned first, each with `volume_id` and `series_gcd_id`. `cover-ingest.yml`'s trade lane fetches 40 volumes an hour from it, every hour. Only volumes in `trade-volume-pins.json` (every pin the matcher made, seeded from its commit history) qualify: trades pinned some other way can point at the monthly volume, and the ingester's size guard only stops a volume more than twice the trade's size. A volume pinned to two series is skipped, since `--missing-only` checks per volume.
- **Sitemaps:** `/sitemap.xml` is an index of `/sitemaps/static.xml`, 16 `series-<hex>.xml` and 27 `creators-<part>.xml` files, rendered on demand and cached a day (`src/lib/sitemap.js`, pure helpers in `src/lib/sitemapCore.js`). `warm-sitemaps.yml` fetches every file daily, ends red and emails the reports address if one stays broken, and is in the cron watchdog. Three traps have silently broken files: PostgREST can't embed `gcd_issues` under `key_issues` because there is no foreign key (all 16 series files returned 500 from Oct 22 to Nov 4, 2026), the anon key gets zero rows from `gcd_issues` with no error (use the service client), and the database's en_US collation sorts punctuation before letters, so an upper bound of `{` or `:` matches nothing (`creatorSlugRange()`).
- **Cron watchdog (added 2026-08-31):** `.github/workflows/cron-watchdog.yml` runs every 6 hours and force-triggers `weekly-refresh.yml` / `gap-probe.yml` via `scripts/cronWatchdog.js` if either's last successful run is older than its expected weekly cadence + a 1-day grace window. Exists because the schedule-trigger reliability problem above hit those two workflows on 2026-08-31 — a full week went by with no run, the gap target lists went stale/exhausted, and every hourly `cover-ingest.yml` run correctly failed its stall health check (0 new covers) for the whole day. Rather than re-discovering this per workflow (Instagram got its own hourly-cron-plus-guard fix earlier; cover-ingest got hourly-instead-of-weekly), this centralizes detection for any workflow added to `WATCHED` in the script. **Stuck jobs (Nov 23, 2026):** re-running a job that fails every time fixes nothing (gcd-issue-refresh failed every run from Nov 15 to 23 because GCD deleted series 174856 and the variant-repair step died on the 404, so a week of new issues such as Midnight Spider-Man #2 never reached the catalog; pricecharting-refresh failed from Nov 20 on a stale `PRICECHARTING_TOKEN` secret). A watched job with no success for two of its windows (at least 24 hours) is now "stuck": the watchdog still re-triggers it, then ends red and emails the reports address with the list once a day (the 12:00 UTC run, or any manual run). The variant repair records GCD 404s in `gcd-gone.json` and skips them, and the issue refresh step runs even if the repair step fails. `checkCoverIngestHealth.js`'s stall failure is doing its job correctly when this happens — the fix is to unstick the upstream gap regeneration, not to loosen the health check.
- **Issue sitemap:** `issue-sitemap.yml` runs `scripts/buildIssueSitemap.js --apply` nightly (08:35 UTC) and stores the issue pages worth listing in `sitemap_issue_chunks` (migration 0100), one row per 50,000-wide `gcd_id` range. A page qualifies if it is a base edition in a US-market series with a linked cover, a `key_issues` row, or at least two credit rows. Audit numbers and reasoning are under "Issue sitemap" in `docs/ARCHITECTURE.md`. Don't rewrite `sitemap_issue_ids()` to start from `gcd_issues`: that reads about 10x the buffers.
- **Recent-release cover latency:** `probeNewReleases.js` compares normalized issue numbers for both new and already-covered ComicVine volumes. A missing recent issue is queued in `gap-manual.json`, and that target is removed from `.ingest-done.json` so the next hourly manual lane processes it. Newly written done entries store the latest cover/store date. Volumes active within 60 days use a 7-day TTL; older, legacy, and field-less entries keep the 30-day TTL. Failed image attempts use the existing retry-backoff, including explicit-volume targets, so an issue with no ComicVine image does not loop hourly.
- **PostgREST's 1000-row cap bit `generateCoverGapTargets.js` too (2026-08-26)** — raising `--limit` past 1000 silently did nothing without `.range()` pagination, discovered when a "5000 limit" run only ever wrote 1000 rows. Same fix as `refreshSeriesSearchCache.js`: paginate in 1000-row pages, don't trust `.limit()` alone above that threshold.
- **eBay parser uses relative imports**, not `@/` aliases — `src/lib/ebayTitleParser.js` imports from `./valuation.js` so it works from raw Node scripts like `scripts/fetchEbayComps.js`. Don't switch it to `@/lib/valuation`; that path only resolves under Next.js.

---

## What Success Looks Like

A user can:
1. Search for any comic series or issue
2. Add it to their collection with grade, condition, variant type, and notes
3. See their total collection's estimated value, automatically derived from recent sold comps
4. Generate a PDF report suitable for insurance or estate planning
5. List books for sale and complete transactions with other collectors
6. Get alerted when a want-list issue drops to their target price
7. See what key issues they're missing from a run they're building
