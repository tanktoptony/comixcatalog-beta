import { NextResponse } from "next/server";
import { baseIssueNumber } from "@/lib/coverMatch";
import { fetchSeriesCoverRows, resolveCovers } from "@/lib/catalog/covers";
import { bestYearFor, parseYear } from "@/lib/years";
import { getServiceClient } from "@/lib/supabase/service";
import { fetchAllPages } from "@/lib/supabase/fetchAllPages";
import { resolvePublisher } from "@/lib/publisher";
import { getAuthedUser } from "@/lib/authServer";
import { ADMIN_ID } from "@/lib/admin";
import { canSeeComic } from "@/lib/review";
import { onSaleYear } from "@/lib/issueDetails";
import { formatLabel, formatTag, formatTagTitle, isCollectedEdition } from "@/lib/seriesFormat";
import { OWNED_STATUSES } from "@/lib/collectionStatus";
import { findOrphanComics } from "@/lib/orphanComics";

// publication_date is null on ~65% of gcd_issues. key_date is GCD's sortable
// approximation that's populated far more reliably — fall back to it so the
// issue's year (and the year-aware cover match) resolve instead of going blank.
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Build a clean English "Month YYYY" (or just "YYYY") display string from
// key_date. Avoids GCD's raw publication_date, which carries the original
// indicia language ("septembre 2008" on Civil War #1 — French cover) and
// rendered verbatim used to leak that into the UI. key_date is consistently
// YYYY-MM-DD with -00 for unknown month/day, so it's the right source.
function formatDisplayDate(row) {
  const keyDate = String(row?.key_date ?? "");
  const m = keyDate.match(/^(\d{4})-(\d{2})/);
  if (m) {
    const year = Number(m[1]);
    const monthIdx = Number(m[2]) - 1;
    if (monthIdx >= 0 && monthIdx <= 11) {
      return `${MONTH_NAMES[monthIdx]} ${year}`;
    }
    return String(year);
  }
  // No usable key_date — emit just the year if we can derive one at all.
  const year = bestYearFor(row);
  return year != null ? String(year) : null;
}

// Year of a matched canonical_covers row. GCD has no date at all on ~60% of
// issues; the cover's own date fills that gap, same as /api/series/[id].
function coverYear(row) {
  if (!row) return null;
  return parseYear(row.cover_date) ?? parseYear(row.series_year);
}

function normalizeIssueNumber(value) {
  return String(value ?? "").trim().toLowerCase();
}

// Strip variant/printing suffixes to the base number — same rule
// /api/series/[id] uses to collapse "1", "1 [Newsstand]" together and to
// decide which canonical_covers rows are "the same issue" for orphan
// synthesis below.
function issueSortValue(issueNumber) {
  const raw = String(issueNumber ?? "").trim();

  if (!raw) return Number.MAX_SAFE_INTEGER;

  const num = Number(raw);
  if (!Number.isNaN(num)) return num;

  const match = raw.match(/^(-?\d+(\.\d+)?)/);
  if (match) {
    const parsed = Number(match[1]);
    if (!Number.isNaN(parsed)) return parsed;
  }

  return Number.MAX_SAFE_INTEGER;
}

function isReasonableIssueNumber(issueNumber) {
  const raw = String(issueNumber ?? "").trim();
  if (!raw) return false;

  const num = Number(raw);
  if (!Number.isNaN(num)) {
    return num >= 0;
  }

  const match = raw.match(/^(\d+(\.\d+)?)/);
  return !!match;
}

const OLD_ISSUE_DETAILS_COLUMNS = "on_sale_date, price, page_count, editing";
const ISSUE_DETAILS_COLUMNS = `${OLD_ISSUE_DETAILS_COLUMNS}, barcode, isbn, notes, indicia_frequency, indicia_publisher, variant_name, keydate, rating`;

async function fetchIssueDetails(supabase, gcdId) {
  let result = await supabase
    .from("gcd_issue_details")
    .select(ISSUE_DETAILS_COLUMNS)
    .eq("gcd_issue_id", gcdId)
    .maybeSingle();
  if (result.error?.code === "42703") {
    result = await supabase
      .from("gcd_issue_details")
      .select(OLD_ISSUE_DETAILS_COLUMNS)
      .eq("gcd_issue_id", gcdId)
      .maybeSingle();
  }
  return result;
}

async function fetchIssueStories(supabase, gcdId) {
  const oldColumns = "type, title, feature, characters, synopsis, sequence_number, page_count, script, pencils, inks, colors, letters";
  let result = await supabase
    .from("gcd_stories")
    .select(`${oldColumns}, job_number, genre`)
    .eq("gcd_issue_id", gcdId)
    .order("sequence_number", { ascending: true });
  if (result.error?.code === "42703") {
    result = await supabase
      .from("gcd_stories")
      .select(oldColumns)
      .eq("gcd_issue_id", gcdId)
      .order("sequence_number", { ascending: true });
  }
  return result;
}

async function fetchIssueReprints(supabase, gcdId) {
  const [fromResult, inResult] = await Promise.all([
    supabase.from("issue_reprints").select("origin_issue_id, target_issue_id, notes").eq("target_issue_id", gcdId).limit(50),
    supabase.from("issue_reprints").select("origin_issue_id, target_issue_id, notes").eq("origin_issue_id", gcdId).limit(50),
  ]);
  // Migration 0060 may not have landed yet. Treat the absent relation as an
  // empty enrichment so the rest of the issue page remains available.
  const rowsFrom = fromResult.error ? [] : fromResult.data ?? [];
  const rowsIn = inResult.error ? [] : inResult.data ?? [];
  const linkedIds = [...new Set([
    ...rowsFrom.map((row) => row.origin_issue_id),
    ...rowsIn.map((row) => row.target_issue_id),
  ].filter(Boolean))];
  if (!linkedIds.length) return { reprintedFrom: [], reprintedIn: [] };

  const { data: issueRows, error: issuesError } = await supabase
    .from("gcd_issues")
    .select("gcd_id, series_gcd_id, issue_number, publication_date, key_date")
    .in("gcd_id", linkedIds);
  if (issuesError) return { reprintedFrom: [], reprintedIn: [] };
  const seriesGcdIds = [...new Set((issueRows ?? []).map((row) => row.series_gcd_id).filter(Boolean))];
  const { data: seriesRows } = seriesGcdIds.length
    ? await supabase.from("series").select("id, gcd_id, title").in("gcd_id", seriesGcdIds)
    : { data: [] };
  const issueById = new Map((issueRows ?? []).map((row) => [row.gcd_id, row]));
  const seriesByGcdId = new Map((seriesRows ?? []).map((row) => [row.gcd_id, row]));
  const label = (linkedId, notes) => {
    const linked = issueById.get(linkedId);
    if (!linked) return null;
    const series = seriesByGcdId.get(linked.series_gcd_id);
    // GCD links foreign editions too; without a series row of ours there is
    // no title to show and no series page behind the link.
    if (!series) return null;
    return {
      gcd_issue_id: linked.gcd_id,
      series_title: series?.title ?? null,
      issue_number: linked.issue_number ?? null,
      year: bestYearFor(linked),
      notes: notes ?? null,
      href: `/issue/gcd-${linked.gcd_id}`,
    };
  };
  return {
    reprintedFrom: rowsFrom.map((row) => label(row.origin_issue_id, row.notes)).filter(Boolean),
    reprintedIn: rowsIn.map((row) => label(row.target_issue_id, row.notes)).filter(Boolean),
  };
}

// Combines a series' real gcd_issues rows with any "orphan" canonical_covers
// rows — covers that exist and are correctly linked via series_gcd_id but
// have no matching gcd_issues row (GCD's mirror is a point-in-time snapshot
// and goes stale for actively-publishing series; see /api/series/[id] for
// the full writeup — Absolute Batman, 2026-08-27, GCD only ever synced issue
// #1 of a real 23-issue run). Both prev/next navigation branches below need
// this same combined list — a viewer can land on either a gcd- or cv- issue
// and must be able to page through the whole run either way.
async function buildCombinedIssueList(seriesGcdId, gcdIssueRows, coverRows, seriesId, supabase) {
  const coverUrl = (path) => path
    ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${path}`
    : null;
  const coversByGcdId = new Map((coverRows ?? [])
    .filter((row) => row.gcd_issue_id && row.storage_path)
    .map((row) => [Number(row.gcd_issue_id), row]));
  const realIssues = (gcdIssueRows ?? []).map((row) => {
    const coverRow = coversByGcdId.get(Number(row.gcd_id));
    return {
      id: `gcd-${row.gcd_id}`,
      issue_number: row.issue_number,
      title: row.title ?? null,
      release_year: bestYearFor(row) ?? coverYear(coverRow),
      cover: coverUrl(coverRow?.storage_path),
    };
  });
  const knownBases = new Set(
    realIssues.map((r) => baseIssueNumber(r.issue_number)).filter(Boolean)
  );
  const orphanByBase = new Map();
  for (const row of coverRows ?? []) {
    if (!row.storage_path) continue;
    const base = baseIssueNumber(row.issue_number);
    if (!base || knownBases.has(base)) continue;
    const existing = orphanByBase.get(base);
    const y = parseYear(row.cover_date) ?? Number(row.series_year ?? 0);
    if (!existing || y < existing.year) orphanByBase.set(base, { row, year: y });
  }
  const orphanComicIds = seriesId && supabase
    ? await findOrphanComics(supabase, seriesId, [...orphanByBase.keys()])
    : new Map();
  const orphanIssues = [...orphanByBase.entries()].map(([base, { row }]) => ({
    id: orphanComicIds.get(base) || `cv-${seriesGcdId}-${base}`,
    issue_number: row.issue_number,
    title: null,
    release_year: parseYear(row.cover_date) ?? (Number(row.series_year) || null),
    cover: coverUrl(row.storage_path),
  }));
  return dedupeSeriesIssueRows([...realIssues, ...orphanIssues]).sort(
    (a, b) => issueSortValue(a.issue_number) - issueSortValue(b.issue_number)
  );
}

function dedupeSeriesIssueRows(rows) {
  const seen = new Set();
  const out = [];

  for (const row of rows) {
    const key = normalizeIssueNumber(row.issue_number);
    if (!key) continue;
    if (!isReasonableIssueNumber(row.issue_number)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }

  return out;
}

export async function GET(req, context) {
  try {
    const { id } = await context.params;
    // Optional viewer id, used to compute per-arc ownership for the "Part of
    // [Arc Name] — you own X of Y" badge surfaced below. Derived from a
    // verified session, not a spoofable query param — otherwise anyone could
    // check whether an arbitrary victim owns a given issue.
    const authedViewer = await getAuthedUser(req);
    const viewerId = authedViewer?.id ?? null;

    const supabase = getServiceClient();
    const degradation = { value: false };

    if (String(id).startsWith("gcd-")) {
      // gcd_id is an integer column — coerce explicitly to avoid implicit
      // string→int casting in Postgres and to reject malformed URLs early.
      const gcdId = Number(String(id).replace(/^gcd-/, ""));
      if (!Number.isInteger(gcdId) || gcdId <= 0) {
        return NextResponse.json({ error: "Invalid GCD id" }, { status: 400 });
      }

      const { data: issue, error: issueError } = await supabase
        .from("gcd_issues")
        .select(`
          gcd_id,
          series_gcd_id,
          issue_number,
          title,
          publication_date,
          key_date
        `)
        .eq("gcd_id", gcdId)
        .single();

      if (issueError || !issue) {
        return NextResponse.json({ error: "Issue not found" }, { status: 404 });
      }

      const [seriesResult, gcdSeriesResult, gcdFormatResult, creditsResult, storiesResult, detailsResult, reprints] = await Promise.all([
        supabase
          .from("series")
          .select(`
            id,
            gcd_id,
            title,
            publisher_id,
            cv_publisher,
            resolved_publisher_cached,
            year_start_cached,
            year_end_cached,
            publisher:publisher_id (
              id,
              name,
              gcd_id
            )
          `)
          .eq("gcd_id", issue.series_gcd_id)
          .single(),
        // Series-level publisher per GCD. Never gcd_issues.publisher_gcd_id:
        // for most rows that is GCD's indicia publisher id, a different id
        // space from gcd_publishers (see scripts/refreshSeriesSearchCache.js).
        supabase
          .from("gcd_series")
          .select("publisher_gcd_id")
          .eq("gcd_id", issue.series_gcd_id)
          .single(),
        // Publishing format (migration 0028). Queried separately from the
        // publisher lookup above so a missing column (migration not applied
        // yet) degrades to "unknown format", not to a lost publisher.
        supabase
          .from("gcd_series")
          .select("publishing_format, binding, publication_type")
          .eq("gcd_id", issue.series_gcd_id)
          .maybeSingle(),
        supabase
          .from("issue_creators")
          .select("role, creators(name, slug)")
          .eq("gcd_issue_id", gcdId),
        fetchIssueStories(supabase, gcdId),
        fetchIssueDetails(supabase, gcdId),
        fetchIssueReprints(supabase, gcdId),
      ]);

      for (const [label, result] of [["credits", creditsResult], ["stories", storiesResult], ["details", detailsResult]]) {
        if (result.error) {
          console.error(`issue ${label} lookup failed:`, result.error.code, result.error.message);
          degradation.value = true;
        }
      }
      const credits = (creditsResult.data ?? []).flatMap((row) => {
        const creator = Array.isArray(row.creators) ? row.creators[0] : row.creators;
        return creator?.name && creator?.slug
          ? [{ role: row.role, name: creator.name, slug: creator.slug }]
          : [];
      });
      const adPagesCount = (storiesResult.data ?? []).filter((story) => /\b(ad|advertisement|filler|promo)\b/i.test(String(story.type ?? "").trim())).length;
      const stories = (storiesResult.data ?? [])
        .filter((story) => !/\b(ad|advertisement|filler)\b/i.test(String(story.type ?? "").trim()))
        .map(({ type, title, feature, characters, synopsis, sequence_number, page_count, job_number, genre, script, pencils, inks, colors, letters }) => ({
          type, title, feature, characters, synopsis, sequence_number, page_count, job_number, genre, script, pencils, inks, colors, letters,
        }));
      const details = detailsResult.error ? null : detailsResult.data ?? null;

      const seriesRow = seriesResult.data;
      const seriesLevelPublisherGcdId = gcdSeriesResult.data?.publisher_gcd_id ?? null;
      const seriesFormat = gcdFormatResult.error ? null : gcdFormatResult.data;
      const collectedEdition = isCollectedEdition(seriesFormat ?? {});

      let seriesLevelPublisherName = null;
      if (seriesLevelPublisherGcdId) {
        const { data: gcdPublisherRows, error: gcdPublisherRowsError } = await supabase
          .from("gcd_publishers")
          .select("gcd_id, name")
          .eq("gcd_id", seriesLevelPublisherGcdId);
        if (gcdPublisherRowsError) {
          console.error("issue publisher lookup failed:", gcdPublisherRowsError.code, gcdPublisherRowsError.message);
          degradation.value = true;
        }
        seriesLevelPublisherName = gcdPublisherRows?.[0]?.name ?? null;
      }

      const seriesId = seriesRow?.id ?? null;
      const seriesTitle = seriesRow?.title ?? issue.title ?? null;

      // Pull the full series issue list up front. One fetch serves two needs:
      // the volume's year span (to span-gate the cover match below, preventing
      // cross-volume bleed) and the prev/next/related navigation further down.
      let seriesIssuesMapped = [];
      let seriesYearMin = null;
      let seriesYearMax = null;
      if (issue.series_gcd_id) {
        const [allIssues, seriesCoverRows] = await Promise.all([
          fetchAllPages(() => supabase
            .from("gcd_issues")
            .select(`
              gcd_id,
              issue_number,
              title,
              publication_date,
              key_date
            `)
            .eq("series_gcd_id", issue.series_gcd_id), "gcd_id")
            .catch((error) => {
              console.error("issue series navigation lookup failed:", error);
              degradation.value = true;
              return [];
            }),
          fetchSeriesCoverRows(supabase, { seriesGcdIds: [issue.series_gcd_id] })
            .catch((error) => {
              console.error("issue series cover navigation failed:", error);
              degradation.value = true;
              return [];
            }),
        ]);

        seriesIssuesMapped = await buildCombinedIssueList(
          issue.series_gcd_id,
          allIssues,
          seriesCoverRows,
          seriesRow?.id,
          supabase
        );

        // Span-gate the cover match below using the REAL gcd_issues dates
        // only — an orphan issue is already ID-matched via series_gcd_id and
        // trivially in span, so widening this on synthetic years would only
        // loosen the guard for no benefit.
        const spanYears = (allIssues ?? [])
          .map((row) => bestYearFor(row))
          .filter((y) => y != null);
        seriesYearMin = spanYears.length ? Math.min(...spanYears) : null;
        seriesYearMax = spanYears.length ? Math.max(...spanYears) : null;
        if (!spanYears.length) {
          seriesYearMin = parseYear(seriesRow?.year_start_cached);
          seriesYearMax = parseYear(seriesRow?.year_end_cached);
        }
      }

      const issueYear = bestYearFor(issue);
      let canonicalMatch = { storage_path: null, canonical_cover_id: null };
      try {
        const resolved = await resolveCovers(supabase, [{
          gcd_issue_id: issue.gcd_id,
          series_gcd_id: issue.series_gcd_id,
          series_title: collectedEdition ? null : seriesTitle,
          issue_number: issue.issue_number,
          year: issueYear,
          series_year_start: seriesYearMin,
          series_year_end: seriesYearMax,
        }]);
        canonicalMatch = resolved.get(issue.gcd_id) ?? canonicalMatch;
      } catch (error) {
        console.error("issue cover resolution failed:", error);
        degradation.value = true;
      }

      // Prefer the precomputed cached value — same posture as the series route
      // (/api/series/[id]). It went through the year-aware audit pipeline, so
      // the issue page and the series page agree on the publisher instead of
      // diverging when a collector clicks through. Only re-resolve when the
      // cache is null.
      //
      // Re-resolution priority (most-trusted → least):
      //   1. Series-level GCD publisher
      //   2. Publishers-table FK on the canonical series row
      //   3. ComicVine's series-level publisher (often the CURRENT IP owner
      //      rather than the original publisher — wrong for old issues)
      //   4. ComicVine's canonical-covers publisher
      //
      // The old code ranked ComicVine first, which made the 1984 Mirage
      // TMNT #1 read as "IDW Publishing" because IDW currently holds the IP.
      const publisherName =
        seriesRow?.resolved_publisher_cached ||
        resolvePublisher({
          cv: seriesLevelPublisherName,
          candidates: [
            seriesRow?.publisher?.name ?? null,
            seriesRow?.cv_publisher ?? null,
            canonicalMatch.publisher ?? null,
          ],
          seriesTitle,
        });

      const cover = canonicalMatch.storage_path
        ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${canonicalMatch.storage_path}`
        : null;

      let variants = [];
      if (canonicalMatch.canonical_cover_id) {
        const { data: variantRows, error: variantRowsError } = await supabase
          .from("cover_variants")
          .select("id, storage_path, sort_order, caption, gcd_issue_id")
          .eq("canonical_cover_id", canonicalMatch.canonical_cover_id)
          .order("sort_order", { ascending: true });
        if (variantRowsError) {
          console.error("issue variants lookup failed:", variantRowsError.code, variantRowsError.message);
          degradation.value = true;
        }
        variants = (variantRows ?? []).map((variant) => ({
          id: variant.id,
          caption: variant.caption ?? null,
          gcdIssueId: variant.gcd_issue_id ?? null,
          storageUrl: variant.storage_path
            ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${variant.storage_path}`
            : null,
          sortOrder: variant.sort_order,
        }));
      }

      let prevIssue = null;
      let nextIssue = null;
      let relatedIssues = [];

      if (seriesIssuesMapped.length > 0) {
        const mapped = seriesIssuesMapped;
        const currentIssueKey = normalizeIssueNumber(issue.issue_number);
        const currentIndex = mapped.findIndex(
          (row) => normalizeIssueNumber(row.issue_number) === currentIssueKey
        );

        if (currentIndex > 0) {
          prevIssue = mapped[currentIndex - 1];
        }

        if (currentIndex >= 0 && currentIndex < mapped.length - 1) {
          nextIssue = mapped[currentIndex + 1];
        }

        if (currentIndex >= 0) {
          relatedIssues = mapped
            .filter((_, idx) => idx >= currentIndex - 2 && idx <= currentIndex + 2)
            .filter((row) => normalizeIssueNumber(row.issue_number) !== currentIssueKey)
            .slice(0, 4);
        }
      }

      // ── Story-arc enrichment ─────────────────────────────────────────
      // Which arcs is THIS issue part of? Then for each, fetch the arc's
      // total issue count and (if a viewer is signed in) how many they own.
      // The result powers the "Part of X-Cutioner's Song — you own 1 of 14"
      // badge on the issue page, with a click-through to /arc/<id>.
      let arcs = [];
      const { data: arcMemberships, error: arcMembershipsError } = await supabase
        .from("story_arc_issues")
        .select("story_arc_id")
        .eq("gcd_issue_id", gcdId);
      if (arcMembershipsError) {
        console.error("issue arc membership lookup failed:", arcMembershipsError.code, arcMembershipsError.message);
        degradation.value = true;
      }

      const arcIds = [...new Set((arcMemberships ?? []).map((r) => r.story_arc_id))];
      if (arcIds.length > 0) {
        // Arc metadata
        const { data: arcRows, error: arcRowsError } = await supabase
          .from("story_arcs")
          .select("id, cv_id, name, image_url")
          .in("id", arcIds);
        if (arcRowsError) {
          console.error("issue arc metadata lookup failed:", arcRowsError.code, arcRowsError.message);
          degradation.value = true;
        }

        // All issues across these arcs — we need them both for the total
        // count (matchable to our catalog) and for the viewer's owned count.
        const { data: allArcIssues, error: allArcIssuesError } = await supabase
          .from("story_arc_issues")
          .select("story_arc_id, gcd_issue_id")
          .in("story_arc_id", arcIds);
        if (allArcIssuesError) {
          console.error("issue arc issues lookup failed:", allArcIssuesError.code, allArcIssuesError.message);
          degradation.value = true;
        }

        // Ownership lookup. Only Pro/Pro-equivalent users should see counts
        // long-term (TBD); for MVP we surface ownership to any signed-in
        // viewer to validate the feature end-to-end.
        const ownedByArc = new Map();
        if (viewerId && allArcIssues?.length) {
          const arcGcdIds = [
            ...new Set(allArcIssues.map((r) => r.gcd_issue_id).filter(Boolean)),
          ];
          if (arcGcdIds.length > 0) {
            const { data: ownedRows, error: ownedRowsError } = await supabase
              .from("user_collections")
              .select("gcd_issue_id")
              .eq("user_id", viewerId)
              .in("status", OWNED_STATUSES)
              .in("gcd_issue_id", arcGcdIds);
            if (ownedRowsError) {
              console.error("issue arc ownership lookup failed:", ownedRowsError.code, ownedRowsError.message);
              degradation.value = true;
            }
            const ownedSet = new Set(
              (ownedRows ?? []).map((r) => Number(r.gcd_issue_id))
            );
            for (const r of allArcIssues) {
              if (r.gcd_issue_id == null) continue;
              if (!ownedSet.has(Number(r.gcd_issue_id))) continue;
              ownedByArc.set(r.story_arc_id, (ownedByArc.get(r.story_arc_id) ?? 0) + 1);
            }
          }
        }

        // Total count per arc — restricted to matchable issues (gcd_issue_id
        // not null) so the denominator is honest about what we can actually
        // verify ownership for.
        const matchableByArc = new Map();
        for (const r of allArcIssues ?? []) {
          if (r.gcd_issue_id == null) continue;
          matchableByArc.set(r.story_arc_id, (matchableByArc.get(r.story_arc_id) ?? 0) + 1);
        }

        arcs = (arcRows ?? []).map((a) => ({
          id: a.id,
          cv_id: a.cv_id,
          name: a.name,
          image_url: a.image_url,
          total: matchableByArc.get(a.id) ?? 0,
          owned: ownedByArc.get(a.id) ?? 0,
          href: `/arc/cv-${a.cv_id}`,
        }));
      }

      // One indexed lookup supplies the curated key-issue reason used by the
      // public issue page and its metadata. Keeping it in this route means the
      // cached server render and the authenticated browser refresh agree.
      let keyIssue = null;
      const { data: keyIssueRow, error: keyIssueError } = await supabase
        .from("key_issues")
        .select("character, reason, tier")
        .eq("gcd_issue_id", gcdId)
        .maybeSingle();
      if (keyIssueError) {
        console.error("issue key lookup failed:", keyIssueError.code, keyIssueError.message);
        degradation.value = true;
      } else if (keyIssueRow) {
        keyIssue = keyIssueRow;
      }

      // Our latest editorial call on this issue (key_rulings, 0079): shown as
      // "Our ruling" so a book collectors ask about explains itself, including
      // ones we decided are not keys. Optional: a failure only hides the note.
      let keyRuling = null;
      const { data: rulingRow, error: rulingError } = await supabase
        .from("key_rulings")
        .select("action, verdict, note, ruled_at")
        .eq("gcd_issue_id", gcdId)
        .is("reverted_at", null)
        .neq("action", "fix_reason")
        .order("ruled_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (rulingError) console.error("issue key ruling lookup failed:", rulingError.code, rulingError.message);
      else if (rulingRow) keyRuling = rulingRow;

      return NextResponse.json({
        degraded: degradation.value,
        issue: {
          id: `gcd-${issue.gcd_id}`,
          source: "gcd",
          series_id: seriesId,
          series_title: seriesTitle,
          series_year_start: parseYear(seriesRow?.year_start_cached),
          series_format: formatLabel(seriesFormat ?? {}),
          series_format_tag: formatTag({ name: seriesTitle, ...seriesFormat }),
          series_format_tag_title: formatTagTitle({ name: seriesTitle, ...seriesFormat }),
          issue_number: issue.issue_number,
          title: issue.title ?? null,
          // The year it came out (on-sale), not the cover year Marvel prints
          // two months ahead. Cover matching above still uses issueYear.
          release_year: onSaleYear(details?.on_sale_date) ?? issueYear ?? coverYear(canonicalMatch),
          publication_date: issue.publication_date ?? null,
          display_date: formatDisplayDate(issue) ?? coverYear(canonicalMatch)?.toString() ?? null,
          publisher: publisherName,
          cover,
          variants,
          created_by: null,
          prev_issue: prevIssue,
          next_issue: nextIssue,
          related_issues: relatedIssues,
          arcs,
          key_issue: keyIssue,
          key_ruling: keyRuling,
          credits,
          stories,
          ad_pages_count: adPagesCount,
          details,
          reprints,
          market: {
            listings_count: 0,
            low: null,
            median: null,
            high: null,
          },
        },
      });
    }

    // Synthetic id for an "orphan" issue: a canonical_covers row correctly
    // linked via series_gcd_id but with no matching gcd_issues row for its
    // series (see /api/series/[id] and buildCombinedIssueList above — GCD's
    // metadata mirror is a point-in-time snapshot that goes stale for
    // actively-publishing series). Format: cv-<series_gcd_id>-<base issue
    // number>, e.g. "cv-226633-2".
    if (String(id).startsWith("cv-")) {
      const match = String(id).match(/^cv-(\d+)-(.+)$/);
      const seriesGcdId = match ? Number(match[1]) : NaN;
      const issueBase = match ? match[2] : null;
      if (!match || !Number.isInteger(seriesGcdId) || seriesGcdId <= 0) {
        return NextResponse.json({ error: "Invalid issue id" }, { status: 400 });
      }

      const [seriesResult, gcdSeriesResult, coverRowsResult, gcdIssuesResult] =
        await Promise.all([
          supabase
            .from("series")
            .select(`
              id,
              gcd_id,
              title,
              publisher_id,
              cv_publisher,
              resolved_publisher_cached,
              year_start_cached,
              year_end_cached,
              publisher:publisher_id (
                id,
                name,
                gcd_id
              )
            `)
            .eq("gcd_id", seriesGcdId)
            .single(),
          supabase
            .from("gcd_series")
            .select("publisher_gcd_id")
            .eq("gcd_id", seriesGcdId)
            .single(),
          fetchSeriesCoverRows(supabase, { seriesGcdIds: [seriesGcdId] })
            .then((data) => ({ data, error: null }))
            .catch((error) => {
              console.error("orphan issue cover lookup failed:", error);
              degradation.value = true;
              return { data: [], error };
            }),
          fetchAllPages(() => supabase
            .from("gcd_issues")
            .select("gcd_id, issue_number, title, publication_date, key_date")
            .eq("series_gcd_id", seriesGcdId), "gcd_id")
            .then((data) => ({ data, error: null }))
            .catch((error) => {
              console.error("orphan issue navigation lookup failed:", error);
              degradation.value = true;
              return { data: [], error };
            }),
        ]);

      const seriesRow = seriesResult.data;
      const seriesLevelPublisherGcdId = gcdSeriesResult.data?.publisher_gcd_id ?? null;
      const seriesId = seriesRow?.id ?? null;
      const seriesTitle = seriesRow?.title ?? null;

      // Same "earliest print wins" tie-break /api/series/[id] uses when more
      // than one cover exists for the same base issue number.
      const matchingRows = (coverRowsResult.data ?? []).filter(
        (row) => baseIssueNumber(row.issue_number) === issueBase
      );
      matchingRows.sort(
        (a, b) => (parseYear(a.cover_date) ?? 0) - (parseYear(b.cover_date) ?? 0)
      );
      const canonicalMatch = matchingRows[0] ?? null;

      if (!canonicalMatch) {
        return NextResponse.json({ error: "Issue not found" }, { status: 404 });
      }

      let seriesLevelPublisherName = null;
      if (seriesLevelPublisherGcdId) {
        const { data: gcdPublisherRows, error: gcdPublisherRowsError } = await supabase
          .from("gcd_publishers")
          .select("gcd_id, name")
          .eq("gcd_id", seriesLevelPublisherGcdId);
        if (gcdPublisherRowsError) {
          console.error("issue publisher lookup failed:", gcdPublisherRowsError.code, gcdPublisherRowsError.message);
          degradation.value = true;
        }
        seriesLevelPublisherName = gcdPublisherRows?.[0]?.name ?? null;
      }

      const publisherName =
        seriesRow?.resolved_publisher_cached ||
        resolvePublisher({
          cv: canonicalMatch.publisher ?? null,
          candidates: [
            seriesLevelPublisherName,
            seriesRow?.publisher?.name ?? null,
            seriesRow?.cv_publisher ?? null,
          ],
          seriesTitle,
        });

      const releaseYear =
        parseYear(canonicalMatch.cover_date) ??
        Number(canonicalMatch.series_year ?? null) ??
        null;

      const cover = canonicalMatch.storage_path
        ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${canonicalMatch.storage_path}`
        : null;

      let variants = [];
      if (canonicalMatch.id) {
        const { data: variantRows, error: variantRowsError } = await supabase
          .from("cover_variants")
          .select("id, storage_path, sort_order, caption, gcd_issue_id")
          .eq("canonical_cover_id", canonicalMatch.id)
          .order("sort_order", { ascending: true });
        if (variantRowsError) {
          console.error("issue variants lookup failed:", variantRowsError.code, variantRowsError.message);
          degradation.value = true;
        }
        variants = (variantRows ?? []).map((variant) => ({
          id: variant.id,
          caption: variant.caption ?? null,
          gcdIssueId: variant.gcd_issue_id ?? null,
          storageUrl: variant.storage_path
            ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${variant.storage_path}`
            : null,
          sortOrder: variant.sort_order,
        }));
      }

      const combined = await buildCombinedIssueList(
        seriesGcdId,
        gcdIssuesResult.data,
        coverRowsResult.data,
        seriesId,
        supabase
      );
      let prevIssue = null;
      let nextIssue = null;
      let relatedIssues = [];
      const currentIndex = combined.findIndex((row) => row.id === id || baseIssueNumber(row.issue_number) === issueBase);
      if (currentIndex > 0) prevIssue = combined[currentIndex - 1];
      if (currentIndex >= 0 && currentIndex < combined.length - 1) {
        nextIssue = combined[currentIndex + 1];
      }
      if (currentIndex >= 0) {
        relatedIssues = combined
          .filter((_, idx) => idx >= currentIndex - 2 && idx <= currentIndex + 2)
          .filter((row) => row.id !== id)
          .slice(0, 4);
      }

      return NextResponse.json({
        degraded: degradation.value,
        issue: {
          id,
          source: "canonical",
          series_id: seriesId,
          series_title: seriesTitle,
          series_year_start: parseYear(seriesRow?.year_start_cached),
          issue_number: canonicalMatch.issue_number,
          release_year: releaseYear,
          publication_date: null,
          display_date: releaseYear != null ? String(releaseYear) : null,
          publisher: publisherName,
          cover,
          variants,
          created_by: null,
          prev_issue: prevIssue,
          next_issue: nextIssue,
          related_issues: relatedIssues,
          arcs: [],
          market: {
            listings_count: 0,
            low: null,
            median: null,
            high: null,
          },
        },
      });
    }

    // Synthetic id for an issue on a GCD-less series — a brand-new or
    // never-catalogued real series with no gcd_series/gcd_issues row at all
    // (see the !series.gcd_id branch in /api/series/[id]). No series_gcd_id
    // exists to ID-match on, so this resolves purely by (series.title, base
    // issue number) against canonical_covers. Format:
    // cvt-<encodeURIComponent(series title)>-<base issue number>.
    if (String(id).startsWith("cvt-")) {
      // Next.js decodes dynamic route params once automatically, so `id`
      // here already has real spaces/punctuation, not %-escapes — match[1]
      // IS the raw series title, no further decodeURIComponent needed. This
      // bit us live: decoding again here while re-*encoding* when building
      // the combined list below (for the outbound prev/next ids) meant the
      // two never matched on the same representation, so findIndex always
      // returned -1 and Next/Prev was silently null for every GCD-less
      // issue. Caught by testing the actual endpoint, not just the count.
      const match = String(id).match(/^cvt-(.+)-([^-]+)$/);
      if (!match) {
        return NextResponse.json({ error: "Invalid issue id" }, { status: 400 });
      }
      const seriesTitle = match[1];
      const issueBase = match[2];

      const [seriesResult, coverRowsResult] = await Promise.all([
        supabase
          .from("series")
          .select(`
            id,
            title,
            publisher_id,
            cv_publisher,
            resolved_publisher_cached,
            publisher:publisher_id ( id, name, gcd_id )
          `)
          .eq("title", seriesTitle)
          .is("gcd_id", null)
          .single(),
        fetchSeriesCoverRows(supabase, { seriesTitles: [seriesTitle] })
          .then((data) => ({ data, error: null }))
          .catch((error) => {
            console.error("gcd-less issue cover lookup failed:", error);
            degradation.value = true;
            return { data: [], error };
          }),
      ]);

      const seriesRow = seriesResult.data;
      const seriesId = seriesRow?.id ?? null;

      const matchingRows = (coverRowsResult.data ?? []).filter(
        (row) => baseIssueNumber(row.issue_number) === issueBase
      );
      matchingRows.sort(
        (a, b) => (parseYear(a.cover_date) ?? 0) - (parseYear(b.cover_date) ?? 0)
      );
      const canonicalMatch = matchingRows[0] ?? null;

      if (!canonicalMatch) {
        return NextResponse.json({ error: "Issue not found" }, { status: 404 });
      }

      const publisherName =
        seriesRow?.resolved_publisher_cached ||
        resolvePublisher({
          cv: canonicalMatch.publisher ?? null,
          candidates: [seriesRow?.publisher?.name ?? null, seriesRow?.cv_publisher ?? null],
          seriesTitle,
        });

      const releaseYear =
        parseYear(canonicalMatch.cover_date) ??
        Number(canonicalMatch.series_year ?? null) ??
        null;

      const cover = canonicalMatch.storage_path
        ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${canonicalMatch.storage_path}`
        : null;

      // Combined list for Next/Prev — the same title-matched pool, deduped
      // by base issue number (earliest print wins), sorted numerically.
      // `base` (unencoded) is the comparison key against the current issue's
      // own already-decoded base; `id` (encoded) is what actually goes out
      // in the response for the frontend's own links to build hrefs from.
      const byBase = new Map();
      for (const row of coverRowsResult.data ?? []) {
        const base = baseIssueNumber(row.issue_number);
        if (!base) continue;
        const existing = byBase.get(base);
        const y = parseYear(row.cover_date) ?? Number(row.series_year ?? 0);
        if (!existing || y < existing.year) byBase.set(base, { row, year: y });
      }
      const combined = [...byBase.entries()]
        .map(([base, { row }]) => ({
          base,
          id: `cvt-${encodeURIComponent(seriesTitle)}-${base}`,
          issue_number: row.issue_number,
          cover: row.storage_path
            ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${row.storage_path}`
            : null,
        }))
        .sort((a, b) => issueSortValue(a.issue_number) - issueSortValue(b.issue_number));

      let prevIssue = null;
      let nextIssue = null;
      let relatedIssues = [];
      const currentIndex = combined.findIndex((row) => row.base === issueBase);
      if (currentIndex > 0) prevIssue = combined[currentIndex - 1];
      if (currentIndex >= 0 && currentIndex < combined.length - 1) {
        nextIssue = combined[currentIndex + 1];
      }
      if (currentIndex >= 0) {
        relatedIssues = combined
          .filter((_, idx) => idx >= currentIndex - 2 && idx <= currentIndex + 2)
          .filter((row) => row.base !== issueBase)
          .slice(0, 4);
      }
      // Strip the internal `base` comparison key before it goes out —
      // callers only need id/issue_number.
      const stripBase = (row) => (row ? { id: row.id, issue_number: row.issue_number, cover: row.cover ?? null } : null);
      prevIssue = stripBase(prevIssue);
      nextIssue = stripBase(nextIssue);
      relatedIssues = relatedIssues.map(stripBase);

      return NextResponse.json({
        degraded: degradation.value,
        issue: {
          // Canonical encoded form, not necessarily byte-identical to
          // whatever the request URL happened to contain.
          id: `cvt-${encodeURIComponent(seriesTitle)}-${issueBase}`,
          source: "canonical",
          series_id: seriesId,
          series_title: seriesTitle,
          series_year_start: parseYear(seriesRow?.year_start_cached),
          issue_number: canonicalMatch.issue_number,
          release_year: releaseYear,
          publication_date: null,
          display_date: releaseYear != null ? String(releaseYear) : null,
          publisher: publisherName,
          cover,
          variants: [],
          created_by: null,
          prev_issue: prevIssue,
          next_issue: nextIssue,
          related_issues: relatedIssues,
          arcs: [],
          market: {
            listings_count: 0,
            low: null,
            median: null,
            high: null,
          },
        },
      });
    }

    const { data: comic, error: comicError } = await supabase
      .from("comics")
      .select(`
        id,
        series_title,
        publisher,
        issue_number,
        release_year,
        series_id,
        gcd_id,
        created_by,
        review_status,
        comic_covers (
          image_path,
          is_primary
        )
      `)
      .eq("id", id)
      .single();

    if (comicError || !comic || !canSeeComic(comic, authedViewer?.id, ADMIN_ID)) {
      return NextResponse.json({ error: "Issue not found" }, { status: 404 });
    }

    // A converted orphan remains a canonical-cover issue. Keep the same rich
    // page shape as the cv- URL, while using the durable comic UUID as its id.
    if (comic.series_id && comic.gcd_id == null) {
      const { data: orphanSeries, error: orphanSeriesError } = await supabase.from("series")
        .select("id, gcd_id, title, cv_publisher, resolved_publisher_cached, year_start_cached, publisher:publisher_id (name)")
        .eq("id", comic.series_id).maybeSingle();
      // Without the series we can't tell if this is a cover-only issue; fall
      // back to the plain comic page and say the response is degraded.
      if (orphanSeriesError) {
        console.error("orphan comic series lookup failed:", orphanSeriesError);
        degradation.value = true;
      }
      if (orphanSeries?.gcd_id != null) {
        const [orphanCovers, orphanGcdIssues] = await Promise.all([
          fetchSeriesCoverRows(supabase, { seriesGcdIds: [orphanSeries.gcd_id] }),
          fetchAllPages(() => supabase.from("gcd_issues").select("gcd_id, issue_number, title, publication_date, key_date")
            .eq("series_gcd_id", orphanSeries.gcd_id), "gcd_id"),
        ]);
        const issueBase = baseIssueNumber(comic.issue_number);
        const canonicalMatch = orphanCovers.find((row) => row.storage_path && baseIssueNumber(row.issue_number) === issueBase);
        const hasGcdMatch = orphanGcdIssues.some((row) => baseIssueNumber(row.issue_number) === issueBase);
        if (canonicalMatch && !hasGcdMatch) {
          const combined = await buildCombinedIssueList(orphanSeries.gcd_id, orphanGcdIssues, orphanCovers, orphanSeries.id, supabase);
          const currentIndex = combined.findIndex((row) => row.id === comic.id || baseIssueNumber(row.issue_number) === issueBase);
          const strip = (row) => row ? { id: row.id, issue_number: row.issue_number, cover: row.cover ?? null } : null;
          const publisher = orphanSeries.resolved_publisher_cached || comic.publisher || orphanSeries.cv_publisher || orphanSeries.publisher?.name || canonicalMatch.publisher || null;
          return NextResponse.json({
            degraded: degradation.value,
            issue: {
              id: comic.id,
              source: "canonical",
              series_id: orphanSeries.id,
              series_title: orphanSeries.title,
              series_year_start: parseYear(orphanSeries.year_start_cached),
              issue_number: canonicalMatch.issue_number,
              release_year: parseYear(canonicalMatch.cover_date) ?? (Number(canonicalMatch.series_year ?? comic.release_year ?? null) || null),
              publication_date: null,
              display_date: comic.release_year ? String(comic.release_year) : null,
              publisher,
              cover: `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${canonicalMatch.storage_path}`,
              variants: [],
              created_by: comic.created_by ?? null,
              prev_issue: strip(currentIndex > 0 ? combined[currentIndex - 1] : null),
              next_issue: strip(currentIndex >= 0 ? combined[currentIndex + 1] : null),
              related_issues: currentIndex >= 0 ? combined.filter((_, index) => index !== currentIndex).slice(Math.max(0, currentIndex - 2), currentIndex + 2).map(strip) : [],
              arcs: [],
              market: { listings_count: 0, low: null, median: null, high: null },
            },
          });
        }
      }
    }

    const userCoverPath =
      comic.comic_covers?.find((c) => c.is_primary)?.image_path ?? null;

    return NextResponse.json({
      degraded: degradation.value,
      issue: {
        id: comic.id,
        source: "user",
        series_id: null,
        series_title: comic.series_title ?? null,
        issue_number: comic.issue_number ?? null,
        release_year: comic.release_year ?? null,
        publication_date: null,
        display_date: comic.release_year ? String(comic.release_year) : null,
        publisher: comic.publisher ?? null,
        cover: userCoverPath
          ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/comic-covers/${userCoverPath}`
          : null,
        variants: [],
        created_by: comic.created_by ?? null,
        prev_issue: null,
        next_issue: null,
        related_issues: [],
        arcs: [],
        market: {
          listings_count: 0,
          low: null,
          median: null,
          high: null,
        },
      },
    });
  } catch (err) {
    console.error("GET /api/issues/[id] crashed:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
