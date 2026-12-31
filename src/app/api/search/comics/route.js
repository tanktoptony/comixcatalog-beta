import { after, NextResponse } from "next/server";
import { baseEditions } from "@/lib/searchEditions";
import { searchSeriesRpc } from "@/lib/searchRpc";
import { getServiceClient } from "@/lib/supabase/service";
import { US_PUBLISHER_ALLOWLIST } from "@/lib/publisher";
import { CDN_CACHE_SHORT } from "@/lib/cdnCache";
import { normalizeSeriesSearchWords } from "@/lib/seriesSearchMatch";
import { compareIssueNumbers } from "@/lib/coverMatch";
import { parseYear } from "@/lib/years";
import { resolveCovers } from "@/lib/catalog/covers";
import { getAuthedUser } from "@/lib/authServer";
import { ADMIN_ID } from "@/lib/admin";
import { unstable_cache } from "next/cache";
import { createServerTiming } from "@/lib/serverTiming";
import { cachedSearchTerm } from "@/lib/searchTermCache";
import { pickSpelling, spellingKeyTag, wordSpellings } from "@/lib/searchAliases";
import { stripSearchQualifiers } from "@/lib/searchQuery";
import { issueNumberMatches, issueNumberOrFilter, trailingTitleYear } from "@/lib/searchIssueMatch";
import { coverTitleAlternates, coverTitleHits, giveawayHits, isUnnumbered, mergeCoverTitleHits, needsCoverTitleRetry, withoutGiveaway } from "@/lib/searchCoverTitle";
import { SEARCH_UNAVAILABLE_MESSAGE, searchRoutePolicy } from "@/lib/searchAvailability";
import { getCachedSeriesSearch } from "@/app/api/search/series/route";
import { insertLinkedWorks, loadLinkedWorks } from "@/lib/linkedWorks";
import {
  DegradedSearchError,
  normalizeSearchCacheTerm,
  SEARCH_CACHE_REVALIDATE_SECONDS,
  sliceSearchResults,
} from "@/lib/searchCache";

function normalizeSearch(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function normalizeForScoring(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\b(the|a|an)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function normalizeIssueNumber(value) {
  return String(value ?? "").trim().toLowerCase();
}

function scoreSeriesTitle(title, normalizedQ) {
  const t = normalizeForScoring(title);
  if (!t || !normalizedQ) return 0;
  if (t === normalizedQ) return 1000;
  if (t.startsWith(normalizedQ)) {
    return 600 - Math.min(300, t.length - normalizedQ.length);
  }
  if (t.includes(normalizedQ)) {
    return 250 - Math.min(200, t.length - normalizedQ.length);
  }
  return 10;
}

function extractIssueNumberFromQuery(q) {
  const trimmed = String(q ?? "").trim();
  const match = trimmed.match(/(?:^|[\s#])(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const num = Number(match[1]);
  if (Number.isInteger(num) && num >= 1900 && num <= 2099) {
    return null;
  }
  return match[1];
}

function stripTrailingIssueNumber(q) {
  const trimmed = String(q ?? "").trim();
  const match = trimmed.match(/([\s#])(\d+(?:\.\d+)?)$/);
  if (!match) return trimmed;
  const num = Number(match[2]);
  if (Number.isInteger(num) && num >= 1900 && num <= 2099) {
    return trimmed;
  }
  return trimmed.slice(0, match.index).trim();
}

function scoreIssueNumberMatch(issueNumber, queriedIssueNumber) {
  if (!queriedIssueNumber) return 0;
  const normalized = normalizeIssueNumber(issueNumber);
  if (!normalized) return 0;
  if (normalized === queriedIssueNumber) return 500;
  const numericQ = Number(queriedIssueNumber);
  if (!Number.isNaN(numericQ) && normalized === String(numericQ)) return 500;
  // "17 (639)": Legacy-era Marvel books carry both numbers.
  return issueNumberMatches(normalized, queriedIssueNumber) ? 500 : 0;
}

function dedupeById(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const key = String(row?.id ?? "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

// Same fix as /api/search/series (see scripts/migrations/0023 and 0024's
// follow-up fix for the full incident writeup): title_normalized has no
// index, so this used to be a full sequential scan every search, ordered
// by issue_count_cached BEFORE relevance was considered — a real series
// backing the exact issue someone searched for could rank outside the old
// top-30 cutoff on a heavily-collided title and never surface.
// result_limit=1000 for the same reason as the series route: verified
// worst-case real totals top out around 687, and 1000 is PostgREST's own
// default response cap regardless of what's requested. Falls back to the
// old ILIKE query if the migration hasn't been run yet.
// onFallback: the ILIKE path is a different (smaller, unranked) candidate set,
// reached today mostly when the RPC times out under load. Callers mark the
// result degraded so it is shown but never cached (search_term_cache, CDN).
async function fetchSeriesCandidates(supabase, searchWords, normalizedQ, onFallback = () => {}) {
  let { data, error } = await searchSeriesRpc(supabase, {
    normalized_term: searchWords,
    allowed_publishers: US_PUBLISHER_ALLOWLIST,
    result_limit: 1000,
  });
  if (!error && (data?.length || searchWords === normalizedQ)) return data ?? [];
  if (searchWords !== normalizedQ) {
    const legacy = await searchSeriesRpc(supabase, {
      normalized_term: normalizedQ,
      allowed_publishers: US_PUBLISHER_ALLOWLIST,
      result_limit: 1000,
    });
    if (!legacy.error) return legacy.data ?? [];
    error ??= legacy.error;
  }

  console.error(
    "series search RPC (search_series_by_relevance_v2, migration 0064) failed, falling back to ILIKE search:",
    error.message
  );
  onFallback();
  const { data: fallbackRows, error: fallbackError } = await supabase
    .from("series")
    .select("gcd_id, title, resolved_publisher_cached, issue_count_cached, us_market")
    .ilike("title_normalized", `%${normalizedQ}%`)
    .not("gcd_id", "is", null)
    .gt("issue_count_cached", 0)
    .or(`us_market.eq.true,and(us_market.is.null,resolved_publisher_cached.in.(${US_PUBLISHER_ALLOWLIST.map((value) => `"${value.replaceAll('"', '\\"')}"`).join(",")}))`)
    .order("issue_count_cached", { ascending: false })
    .limit(30);
  if (fallbackError) throw fallbackError;
  return fallbackRows ?? [];
}

async function computeComicsResponse(req) {
  const timing = createServerTiming();
  for (const phase of ["auth", "candidates", "issues", "ranking", "covers", "serialization"]) timing.set(phase);
  const json = (body, init) => {
    const response = timing.measureSync("serialization", () => NextResponse.json(body, init));
    response.headers.set("Server-Timing", timing.header());
    return response;
  };
  try {
    const viewer = await timing.measure("auth", () => getAuthedUser(req));
    const { searchParams } = new URL(req.url);
    const q = (searchParams.get("q") || "").trim();
    // Only the volume and format words come out here; the issue/year logic
    // below runs on the rest exactly as before (see stripSearchQualifiers).
    const { query: baseQuery, volume } = stripSearchQualifiers(q);
    const queriedIssueNumber = extractIssueNumberFromQuery(baseQuery);
    const strippedQuery = stripTrailingIssueNumber(baseQuery);
    let titleQuery = queriedIssueNumber && strippedQuery ? strippedQuery : baseQuery;
    // "uncanny x-men 2019 17": a title ending in the year its run began picks
    // that run, the way "vol 5" does below. The year only counts when series
    // search has a run of exactly that title starting that year, so "Spider-Man
    // 2099" stays a title. Before this the year stayed in the title text and
    // every Uncanny X-Men #17 ranked the same.
    let yearSeriesGcdId = null;
    const titledYear = volume == null ? trailingTitleYear(titleQuery) : null;
    if (titledYear) {
      try {
        const seriesResult = await getCachedSeriesSearch(`${titledYear.title} ${titledYear.year}`, { limit: 40 });
        const wanted = normalizeForScoring(titledYear.title);
        const run = seriesResult.series?.find((row) =>
          Number(row.year_start) === titledYear.year && normalizeForScoring(row.title) === wanted);
        if (run?.gcd_id != null) {
          yearSeriesGcdId = run.gcd_id;
          titleQuery = titledYear.title;
        }
      } catch (error) {
        console.error("year series resolution for comics failed:", error);
      }
    }
    const normalizedQ = normalizeSearch(titleQuery);
    const searchWords = normalizeSeriesSearchWords(titleQuery);
    let normalizedQForScoring = normalizeForScoring(titleQuery);
    const internalFull = searchParams.get("full") === "1";
    const limit = Math.max(1, Math.min(Number(searchParams.get("limit") || 36), internalFull ? 120 : 36));
    const offset = Math.max(0, Number(searchParams.get("offset") || 0));

    if (!q || !normalizedQ) {
      return json({ comics: [] });
    }

    const supabase = getServiceClient();
    let searchDegraded = false;
    const spellings = wordSpellings(searchWords);

    // User-comics search and series-candidate search are independent —
    // run them concurrently instead of back-to-back (found while chasing
    // the "slow, staggered" search complaint 2026-08-28; this route did
    // up to 5 sequential round trips per request before this pass).
    const [userComicsResult, seriesCandidates] = await timing.measure("candidates", () => Promise.all([
      offset === 0
        ? supabase
            .from("comics")
            .select(`
              id,
              series_title,
              publisher,
              issue_number,
              release_year,
              variant_name,
              created_by,
              review_status,
              comic_covers (
                image_path,
                is_primary
              )
            `)
            .ilike("series_title", `%${titleQuery}%`)
            // A contributed comic that's been matched to a catalog issue
            // (comics.gcd_id) already shows up as that issue; listing it
            // again just puts a duplicate in the results.
            .is("gcd_id", null)
            .or(viewer?.id === ADMIN_ID ? "review_status.eq.approved,review_status.neq.approved" : viewer ? `review_status.eq.approved,created_by.eq.${viewer.id}` : "review_status.eq.approved")
            .order("created_at", { ascending: false })
            .limit(20)
        : Promise.resolve({ data: [] }),
      // "Dr. Fate" also searches "doctor fate" (GCD's spelling), and back.
      Promise.all(spellings.map((words, i) => (i === 0
        ? fetchSeriesCandidates(supabase, searchWords, normalizedQ, () => { searchDegraded = true; })
        : fetchSeriesCandidates(supabase, words, words, () => { searchDegraded = true; })
      ).catch((err) => {
        console.error("series search for comics failed:", err);
        searchDegraded = true;
        return [];
      }))).then((sets) => dedupeById(sets.flat())),
    ]));
    if (spellings.length > 1) normalizedQForScoring = normalizeForScoring(pickSpelling(spellings, seriesCandidates.map((row) => row.title), normalizeForScoring));

    if (userComicsResult.error) throw userComicsResult.error;

    let preferredSeriesGcdId = yearSeriesGcdId;
    if (volume != null) {
      try {
        const seriesResult = await getCachedSeriesSearch(q, { limit: 40 });
        preferredSeriesGcdId = seriesResult.series?.find((row) => row.volume_index === volume)?.gcd_id ?? null;
      } catch (error) {
        console.error("volume series resolution for comics failed:", error);
        searchDegraded = true;
      }
    }

    const userRows = (userComicsResult.data ?? []).map((comic) => ({
      id: comic.id,
      series_title: comic.series_title ?? null,
      publisher: comic.publisher ?? null,
      issue_number: comic.issue_number,
      release_year: comic.release_year,
      variant_name: comic.variant_name,
      created_by: comic.created_by ?? null,
      cover_path:
        comic.comic_covers?.find((c) => c.is_primary)?.image_path ?? null,
      __source: "user",
    }));

    // A trade matching the cover title brings in the run it collects
    // ("Star Wars: Princess Leia 3" is Princess Leia #3), scored as the trade.
    let linkedCandidates = seriesCandidates;
    try {
      const worksByEdition = await loadLinkedWorks(supabase, seriesCandidates);
      linkedCandidates = insertLinkedWorks(seriesCandidates, worksByEdition, (work) => work, (edition) => ({ __linkedFrom: edition.title }));
    } catch (error) {
      console.error("linked work lookup for comics failed:", error);
    }
    const scoredSeries = linkedCandidates
      .map((s) => ({
        ...s,
        __score: Math.max(
          scoreSeriesTitle(s.title, normalizedQForScoring),
          // One over the trade, so the run's single issues list before it.
          s.__linkedFrom != null ? scoreSeriesTitle(s.__linkedFrom, normalizedQForScoring) + 1 : -Infinity,
        )
          + (Number(s.gcd_id) === Number(preferredSeriesGcdId) ? 2000 : 0),
      }))
      .sort((a, b) => {
        const scoreDelta = b.__score - a.__score;
        if (scoreDelta) return scoreDelta;
        return compareIssueNumbers(a.issue_number, b.issue_number);
      });

    const strongSeries = scoredSeries.filter((s) => s.__score > 10);
    const seriesPool = (strongSeries.length > 0 ? strongSeries : scoredSeries).slice(
      0,
      20
    );
    const seriesGcdIds = [
      ...new Set(seriesPool.map((s) => s.gcd_id).filter(Boolean)),
    ];

    const seriesLookup = Object.fromEntries(
      seriesPool.map((s) => [
        String(s.gcd_id),
        {
          title: s.title ?? null,
          publisher: s.resolved_publisher_cached ?? "Unknown Publisher",
          year_start: s.year_start_cached ?? null,
          year_end: s.year_end_cached ?? null,
        },
      ])
    );

    let gcdRows = [];
    if (seriesGcdIds.length > 0) {
      const baseFetchLimit = Math.min(120, offset + limit + 40);
      const { data: baseGcdIssues, error: gcdError } = await timing.measure("issues", () => supabase
        .from("gcd_issues")
        .select("gcd_id, series_gcd_id, issue_number, title, publication_date, variant_of_gcd_id")
        .in("series_gcd_id", seriesGcdIds)
        .order("gcd_id", { ascending: true })
        .limit(baseFetchLimit));

      if (gcdError) {
        console.error("gcd issue search failed:", gcdError);
        searchDegraded = true;
      } else {
        let gcdIssues = baseGcdIssues ?? [];

        if (queriedIssueNumber) {
          const { data: matchingIssueRows, error: matchingIssueError } =
            await supabase
              .from("gcd_issues")
              .select("gcd_id, series_gcd_id, issue_number, title, publication_date, variant_of_gcd_id")
              .in("series_gcd_id", seriesGcdIds)
              .or(issueNumberOrFilter(queriedIssueNumber) ?? `issue_number.eq.${queriedIssueNumber}`)
              .limit(100);

          if (matchingIssueError) {
            console.error(
              "gcd issue-number targeted fetch failed:",
              matchingIssueError
            );
            searchDegraded = true;
          } else if (matchingIssueRows?.length) {
            const seen = new Set(gcdIssues.map((r) => r.gcd_id));
            for (const row of matchingIssueRows) {
              if (!seen.has(row.gcd_id)) {
                gcdIssues.push(row);
                seen.add(row.gcd_id);
              }
            }
          }
        }

        // One-shots and Free Comic Book Day books are filed with no number
        // ("[nn]"). They used to be dropped here, so "Tons of Strange" found
        // nothing in issue search while its series was in the catalog. Only a
        // blank number is dropped now. A one-shot answers "#1" when its series
        // has no real #1 (__oneShot below).
        const seriesWithIssueOne = new Set(gcdIssues
          .filter((issue) => String(issue.issue_number ?? "").trim() === "1")
          .map((issue) => String(issue.series_gcd_id)));
        gcdRows = baseEditions(gcdIssues)
          .filter((issue) => String(issue.issue_number ?? "").trim())
          .map((issue) => {
            const seriesInfo = seriesLookup[String(issue.series_gcd_id)] ?? {};
            return {
              id: `gcd-${issue.gcd_id}`,
              gcd_issue_id: issue.gcd_id,
              series_gcd_id: issue.series_gcd_id,
              series_title: seriesInfo.title ?? issue.title ?? null,
              publisher: seriesInfo.publisher ?? "Unknown Publisher",
              issue_number: issue.issue_number,
              release_year: parseYear(issue.publication_date),
              variant_name: null,
              created_by: null,
              __source: "gcd",
              series_year_start: seriesInfo.year_start,
              series_year_end: seriesInfo.year_end,
              __oneShot: isUnnumbered(issue.issue_number) && !seriesWithIssueOne.has(String(issue.series_gcd_id)),
            };
          });
      }
    }

    const stopRanking = timing.start("ranking");
    // A run brought in by its trade ranks its issues as the trade would.
    const linkedTitles = new Map(seriesPool.filter((s) => s.__linkedFrom != null).map((s) => [String(s.gcd_id), s.__linkedFrom]));
    const ranked = dedupeById([...userRows, ...gcdRows])
      .map((row) => ({
        ...row,
        __score:
          Math.max(
            scoreSeriesTitle(row.series_title, normalizedQForScoring),
            linkedTitles.has(String(row.series_gcd_id))
              ? scoreSeriesTitle(linkedTitles.get(String(row.series_gcd_id)), normalizedQForScoring) + 1
              : -Infinity,
          ) +
          scoreIssueNumberMatch(row.issue_number, queriedIssueNumber) +
          (row.__oneShot && Number(queriedIssueNumber) === 1 ? 500 : 0) +
          (Number(row.series_gcd_id) === Number(preferredSeriesGcdId) ? 2000 : 0) +
          (row.__source === "user" ? 50 : 0),
      }))
      .sort((a, b) => b.__score - a.__score);

    // Printing-variant dedup. GCD models each printing of the same comic as
    // its own gcd_series row (direct edition, newsstand, 2nd print, foreign
    // distribution). Result: searching "spider-man 35" returns 8 identical
    // tiles for what's effectively one comic. Collapse on
    // (normalized title, issue#, year, normalized publisher) and keep the
    // highest-scoring representative. The total survives via variant_count
    // for transparency. User-added rows are NEVER collapsed — they're each
    // a real distinct copy in someone's collection.
    const normPub = (s) =>
      String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const variantGroups = new Map();
    const collapsed = [];
    for (const row of ranked) {
      if (row.__source !== "gcd") {
        collapsed.push(row);
        continue;
      }
      const key = [
        normalizeSearch(row.series_title),
        normalizeIssueNumber(row.issue_number),
        row.release_year ?? "",
        normPub(row.publisher),
      ].join("::");
      if (!variantGroups.has(key)) {
        variantGroups.set(key, { row, count: 1 });
        collapsed.push(row);
      } else {
        variantGroups.get(key).count += 1;
      }
    }
    // Stamp variant_count on the representative row for any group with >1 variant
    for (const row of collapsed) {
      if (row.__source !== "gcd") continue;
      const key = [
        normalizeSearch(row.series_title),
        normalizeIssueNumber(row.issue_number),
        row.release_year ?? "",
        normPub(row.publisher),
      ].join("::");
      const grp = variantGroups.get(key);
      if (grp && grp.count > 1) row.variant_count = grp.count;
    }

    const pageSlice = collapsed.slice(offset, offset + limit);
    stopRanking();

    const gcdSlice = pageSlice.filter((row) => row.__source === "gcd");
    const resolvedCovers = internalFull
      ? new Map()
      : await timing.measure("covers", () => resolveCovers(supabase, gcdSlice.map((row) => ({
      gcd_issue_id: row.gcd_issue_id,
      series_gcd_id: row.series_gcd_id,
      series_title: row.series_title,
      issue_number: row.issue_number,
      year: row.release_year,
      series_year_start: row.series_year_start,
      series_year_end: row.series_year_end,
      publisher: row.publisher,
    }))));

    const comics = pageSlice.map(({ __score, __oneShot, ...row }) => {
      if (internalFull) return row;
      // Keep __source on the response. Stripping it made the frontend default
      // every result to "user" (Header.js / SearchPageClient.js both do
      // `row.__source || "user"`), so canonical gcd issues were mislabeled
      // "User Added". Now "gcd" rows correctly carry their source.
      if (row.__source !== "gcd") return row;
      const storagePath = resolvedCovers.get(row.gcd_issue_id)?.storage_path ?? null;
      const { gcd_issue_id, series_gcd_id, series_year_start, series_year_end, ...publicRow } = row;
      return {
        ...publicRow,
        cover_path: storagePath
          ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${storagePath}`
          : null,
      };
    });

    // Signed-in results can include the viewer's own pending books, so they
    // must never land in the shared CDN cache (it keys on the URL, not the
    // viewer). Signed-out results are the same for everyone and stay cached.
    if (searchDegraded) return json({ comics, degraded: true }, { headers: { "Cache-Control": "private, no-store" } });
    return json({ comics }, { headers: viewer ? { "Cache-Control": "private, no-store" } : CDN_CACHE_SHORT });
  } catch (err) {
    console.error("GET /api/search/comics crashed:", err);
    const policy = searchRoutePolicy({ failed: true });
    return json(
      { error: SEARCH_UNAVAILABLE_MESSAGE },
      { status: policy.status, headers: { "Cache-Control": policy.cacheControl } }
    );
  }
}

// The full public result for one term (approved contributions + catalog
// issues, ranked, no covers). Stored per term in search_term_cache; a
// degraded result is returned but never stored.
async function computeComicsTermOnce(normalizedTerm) {
  const response = await computeComicsResponse(
    new Request(`http://internal/api/search/comics?q=${encodeURIComponent(normalizedTerm)}&limit=120&offset=0&full=1`)
  );
  const serverTiming = response.headers.get("Server-Timing") || "";
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || SEARCH_UNAVAILABLE_MESSAGE);
  return { ...result, _serverTiming: serverTiming };
}

// A cover title that misses the asked-for issue is retried with the shorter
// names GCD files it under (src/lib/searchCoverTitle.js): "the mighty
// avengers 243" adds Avengers #243 ahead of what the full name found. The
// retries run only on a miss, one at a time, and stop at the first name that
// finds the issue. The combined result is what search_term_cache stores, so
// a term pays for this once per refresh, not per visitor.
async function computeComicsTerm(normalizedTerm) {
  const primary = await computeComicsTermOnce(normalizedTerm);
  const { query: baseQuery } = stripSearchQualifiers(normalizedTerm);
  const asked = extractIssueNumberFromQuery(baseQuery);
  const stripped = stripTrailingIssueNumber(baseQuery);
  const title = asked && stripped ? stripped : baseQuery;
  if (!needsCoverTitleRetry(primary.comics, asked)) return primary;
  const giveaway = withoutGiveaway(title);
  const tries = [
    ...(giveaway ? [{ term: giveaway, hits: giveawayHits }] : []),
    ...coverTitleAlternates(title).map((alternate) => ({
      term: asked ? `${alternate} ${asked}` : alternate,
      hits: (rows) => coverTitleHits(rows, asked),
    })),
  ];
  for (const { term: alternate, hits: pickHits } of tries) {
    try {
      const retry = await computeComicsTermOnce(alternate);
      const hits = pickHits(retry.comics);
      if (!hits.length) continue;
      return {
        ...primary,
        comics: mergeCoverTitleHits(hits, primary.comics),
        ...(primary.degraded || retry.degraded ? { degraded: true } : {}),
      };
    } catch (error) {
      console.error("cover-title retry failed:", alternate, error);
      return primary;
    }
  }
  return primary;
}

// Only used when search_term_cache can't be read (migration 0068 missing).
const legacyCachedComicsSearch = unstable_cache(
  async (normalizedTerm) => {
    const measured = await computeComicsTerm(normalizedTerm);
    if (measured.degraded) throw new DegradedSearchError(measured);
    return measured;
  },
  ["search-comics-v2"],
  { revalidate: SEARCH_CACHE_REVALIDATE_SECONDS, tags: ["search"] }
);

// A signed-in viewer also sees their own unapproved contributions (the admin
// sees everyone's). Only that part is per viewer, so it is one small query
// merged into the shared result, ranked with the same score the full
// computation uses. Before this, any signed-in search skipped the cache.
async function viewerPendingRows(supabase, viewer, titleQuery) {
  let query = supabase
    .from("comics")
    .select(`
      id,
      series_title,
      publisher,
      issue_number,
      release_year,
      variant_name,
      created_by,
      review_status,
      comic_covers (
        image_path,
        is_primary
      )
    `)
    .ilike("series_title", `%${titleQuery}%`)
    .is("gcd_id", null)
    .neq("review_status", "approved");
  if (viewer.id !== ADMIN_ID) query = query.eq("created_by", viewer.id);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(20);
  if (error) throw error;
  return (data ?? []).map((comic) => ({
    id: comic.id,
    series_title: comic.series_title ?? null,
    publisher: comic.publisher ?? null,
    issue_number: comic.issue_number,
    release_year: comic.release_year,
    variant_name: comic.variant_name,
    created_by: comic.created_by ?? null,
    cover_path: comic.comic_covers?.find((c) => c.is_primary)?.image_path ?? null,
    __source: "user",
  }));
}

function mergeViewerRows(rows, extra, q) {
  if (!extra.length) return rows;
  const { query: baseQuery } = stripSearchQualifiers(q);
  const queriedIssueNumber = extractIssueNumberFromQuery(baseQuery);
  const strippedQuery = stripTrailingIssueNumber(baseQuery);
  const titleQuery = queriedIssueNumber && strippedQuery ? strippedQuery : baseQuery;
  const normalizedQForScoring = normalizeForScoring(titleQuery);
  const score = (row) =>
    scoreSeriesTitle(row.series_title, normalizedQForScoring) +
    scoreIssueNumberMatch(row.issue_number, queriedIssueNumber) +
    (row.__source === "user" ? 50 : 0);
  // Cached rows are already in score order; a stable sort keeps them that
  // way and puts the viewer's own books ahead of equal-scoring rows.
  return dedupeById([...extra, ...rows])
    .map((row) => ({ row, score: score(row) }))
    .sort((a, b) => b.score - a.score)
    .map(({ row }) => row);
}

export async function getCachedComicsSearch(q, { limit = 36, offset = 0, viewer = null } = {}) {
  const normalizedTerm = normalizeSearchCacheTerm(q);
  const supabase = getServiceClient();
  const [{ result, state }, pending] = await Promise.all([
    cachedSearchTerm(supabase, {
      kind: "comics",
      key: `v2${spellingKeyTag(normalizedTerm)}|${normalizedTerm}`,
      compute: () => computeComicsTerm(normalizedTerm),
      schedule: after,
      fallback: () => legacyCachedComicsSearch(normalizedTerm).catch((error) => {
        if (error instanceof DegradedSearchError) return error.result;
        throw error;
      }),
    }),
    viewer && offset === 0
      ? viewerPendingRows(supabase, viewer, (() => {
        const { query: baseQuery } = stripSearchQualifiers(q);
        const issue = extractIssueNumberFromQuery(baseQuery);
        const stripped = stripTrailingIssueNumber(baseQuery);
        return issue && stripped ? stripped : baseQuery;
      })())
      : Promise.resolve([]),
  ]);
  const ranked = mergeViewerRows(result.comics ?? [], pending, q);
  const selected = sliceSearchResults(ranked, { limit, offset });
  const gcdRows = selected.filter((row) => row.__source === "gcd");
  const covers = await resolveCovers(supabase, gcdRows.map((row) => ({
    gcd_issue_id: row.gcd_issue_id,
    series_gcd_id: row.series_gcd_id,
    series_title: row.series_title,
    issue_number: row.issue_number,
    year: row.release_year,
    series_year_start: row.series_year_start,
    series_year_end: row.series_year_end,
    publisher: row.publisher,
  })));
  const comics = selected.map((row) => {
    if (row.__source !== "gcd") return row;
    const storagePath = covers.get(row.gcd_issue_id)?.storage_path ?? null;
    const { gcd_issue_id, series_gcd_id, series_year_start, series_year_end, ...publicRow } = row;
    return {
      ...publicRow,
      cover_path: storagePath
        ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${storagePath}`
        : null,
    };
  });
  return { ...result, comics, _cacheState: state };
}

export async function GET(req) {
  const timing = createServerTiming();
  for (const phase of ["auth", "search_cache", "serialization"]) timing.set(phase);
  try {
    const viewer = await timing.measure("auth", () => getAuthedUser(req));
    const { searchParams } = new URL(req.url);
    const q = (searchParams.get("q") || "").trim();
    const limit = Math.max(1, Math.min(Number(searchParams.get("limit") || 36), 36));
    const offset = Math.max(0, Number(searchParams.get("offset") || 0));
    if (!q) return NextResponse.json({ comics: [] }, { headers: { "Server-Timing": timing.header() } });

    // The public result is shared; a signed-in viewer's own pending books are
    // merged in per request, so their responses stay out of the shared CDN.
    const result = await timing.measure("search_cache", () => getCachedComicsSearch(q, { limit, offset, viewer }));
    const { _serverTiming, _cacheState, ...body } = result;
    const privateResponse = result.degraded || viewer;
    const response = timing.measureSync("serialization", () => NextResponse.json(
      body,
      { headers: privateResponse ? { "Cache-Control": "private, no-store" } : CDN_CACHE_SHORT }
    ));
    response.headers.set("Server-Timing", [_serverTiming, timing.header()].filter(Boolean).join(", "));
    response.headers.set("X-Search-Cache", _cacheState);
    return response;
  } catch (err) {
    console.error("GET /api/search/comics crashed:", err);
    const policy = searchRoutePolicy({ failed: true });
    const response = NextResponse.json(
      { error: SEARCH_UNAVAILABLE_MESSAGE },
      { status: policy.status, headers: { "Cache-Control": policy.cacheControl } }
    );
    response.headers.set("Server-Timing", timing.header());
    return response;
  }
}
