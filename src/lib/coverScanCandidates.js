import { searchSeriesRpc } from "./searchRpc.js";
import { US_PUBLISHER_ALLOWLIST } from "./publisher.js";
import { normalizeSeriesSearchWords } from "./seriesSearchMatch.js";
import { baseIssueNumber } from "./coverMatch.js";
import { collapseCoverPrintings, fcbdSearchWords, rankCoverCandidates, titleTokens, versionName } from "./coverScan.js";
import { resolveCovers } from "./catalog/covers.js";

// Catalog candidates for what a cover scan read. Lives outside the route so
// it can be run against real scans from a script.
const publicCover = (path) => path ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${path}` : null;
const exactCover = (covers, gcdIssueId) => {
  const cover = covers.get(Number(gcdIssueId));
  return cover?.source === "gcd_issue_id" ? publicCover(cover.storage_path) : null;
};

export async function findCandidates(supabase, extracted) {
  const term = normalizeSeriesSearchWords(extracted.series_title);
  // "versus" stands for "vs." too (titleTokens()), so it can't narrow a name match.
  const directTokens = titleTokens(extracted.series_title).filter((token) => token.length > 1 && token !== "versus").slice(0, 8);
  let directQuery = supabase.from("gcd_series")
    .select("gcd_id, name, year_began, year_ended, publisher_gcd_id")
    .limit(50);
  for (const token of directTokens) directQuery = directQuery.ilike("name", `%${token}%`);
  // A Free Comic Book Day cover rarely carries every word of GCD's series
  // name, so FCBD series are also looked up by each distinctive word alone.
  const fcbdQueries = fcbdSearchWords(extracted).map((word) => supabase.from("gcd_series")
    .select("gcd_id, name, year_began, year_ended, publisher_gcd_id")
    .ilike("name", "%free comic book day%").ilike("name", `%${word}%`)
    .limit(50));
  const [{ data: seriesRows, error: seriesError }, directResult, ...fcbdResults] = await Promise.all([
    searchSeriesRpc(supabase, { normalized_term: term, allowed_publishers: US_PUBLISHER_ALLOWLIST, result_limit: 1000 }),
    directTokens.length ? directQuery : Promise.resolve({ data: [], error: null }),
    ...fcbdQueries,
  ]);
  if (seriesError) throw seriesError;
  // The gcd_series lookups only add GCD-only series to the main search, so a
  // failed one costs its extras, not the whole scan.
  for (const result of [directResult, ...fcbdResults]) {
    if (result.error) console.error("cover-scan gcd_series lookup failed:", result.error.code, result.error.message);
  }
  const gcdSeriesRows = [...new Map([directResult, ...fcbdResults]
    .flatMap((result) => (result.error ? [] : result.data ?? []))
    .map((row) => [Number(row.gcd_id), row])).values()];
  let gcdOnlyRows = [];
  if (gcdSeriesRows.length) {
    // No FK from gcd_series to gcd_publishers exists (PostgREST can't embed
    // it), so publishers are read separately and held to the same US
    // scope the main search uses: the series search RPC accepts a series
    // that is US-market OR has an allowlisted publisher. gcd_publishers holds
    // GCD's own names ("DC", not "DC Comics"), so country carries most of it.
    // US only: the us_market policy (migration 0037) excludes some Canadian
    // publishers on purpose; Canadian series still come through the main search.
    const pubIds = [...new Set(gcdSeriesRows.map((row) => row.publisher_gcd_id).filter((v) => v != null))];
    const { data: pubs, error: pubError } = pubIds.length
      ? await supabase.from("gcd_publishers").select("gcd_id, name, country").in("gcd_id", pubIds)
      : { data: [], error: null };
    if (pubError) {
      console.error("cover-scan publisher lookup failed:", pubError.code, pubError.message);
    } else {
      const allowed = new Set(US_PUBLISHER_ALLOWLIST);
      const pubName = new Map((pubs ?? []).map((p) => [p.gcd_id, p.name]));
      const inScope = new Set((pubs ?? [])
        .filter((p) => String(p.country ?? "").toLowerCase() === "us" || allowed.has(p.name))
        .map((p) => p.gcd_id));
      gcdOnlyRows = gcdSeriesRows
        .filter((row) => inScope.has(row.publisher_gcd_id))
        .map((row) => ({ ...row, publisher_name: pubName.get(row.publisher_gcd_id) }));
    }
  }
  const seriesById = new Map((seriesRows ?? []).slice(0, 100).map((row) => [Number(row.gcd_id), row]));
  for (const row of gcdOnlyRows) {
    const id = Number(row.gcd_id);
    if (!seriesById.has(id)) seriesById.set(id, {
      gcd_id: id,
      title: row.name,
      year_start_cached: row.year_began,
      year_end_cached: row.year_ended,
      resolved_publisher_cached: row.publisher_name ?? null,
    });
  }
  const series = [...seriesById.values()];
  const ids = series.map((s) => Number(s.gcd_id)).filter(Number.isFinite);
  if (!ids.length) return [];
  // No leading number ("nn", "FCBD", blank) means GCD's numberless "[nn]";
  // a "1" may also be one, which scanIssueFilter() settles per series.
  const base = baseIssueNumber(extracted.issue_number);
  let issueQuery = supabase.from("gcd_issues")
    .select("gcd_id, series_gcd_id, issue_number, publication_date, key_date, variant_name, base_gcd_issue_id")
    .in("series_gcd_id", ids);
  // A null number is numberless too (see isNumberlessIssue()).
  if (base == null) issueQuery = issueQuery.or('issue_number.eq."[nn]",issue_number.is.null');
  else if (base === "1") issueQuery = issueQuery.or('issue_number.ilike.1*,issue_number.eq."[nn]",issue_number.is.null');
  else issueQuery = issueQuery.ilike("issue_number", `${base}%`);
  const { data: issues, error: issueError } = await issueQuery.order("gcd_id", { ascending: true }).limit(1000);
  if (issueError) throw issueError;
  const ranked = rankCoverCandidates(extracted, series, issues ?? []);
  const coverInputs = ranked.map(({ issue, series: s }) => ({
    gcd_issue_id: Number(issue.gcd_id), series_gcd_id: Number(issue.series_gcd_id),
    series_title: s.title, issue_number: issue.issue_number,
    year: Number(String(issue.key_date ?? issue.publication_date ?? "").match(/\b(\d{4})\b/)?.[1]) || null,
    series_year_start: s.year_start_cached ?? null, series_year_end: s.year_end_cached ?? null,
  }));
  const covers = await resolveCovers(supabase, coverInputs);
  const distinct = collapseCoverPrintings(ranked, covers, extracted).slice(0, 3);
  return distinct.map(({ issue, series: s, versions, versionPicked }) => ({
    id: `gcd-${issue.gcd_id}`, gcd_issue_id: Number(issue.gcd_id), series_title: s.title,
    issue_number: issue.issue_number, year: Number(String(issue.key_date ?? issue.publication_date ?? "").match(/\b(\d{4})\b/)?.[1]) || null,
    publisher: s.resolved_publisher_cached ?? null,
    cover_path: versionName(issue) === "Regular edition" ? publicCover(covers.get(Number(issue.gcd_id))?.storage_path) : exactCover(covers, issue.gcd_id),
    __source: "gcd",
    version_name: versionName(issue), version_picked: Boolean(versionPicked),
    // A version shows only a cover filed under its own issue id: a variant
    // must never borrow the regular cover's art as if it were its own.
    versions: (versions ?? []).slice(0, 40).map((version) => ({ ...version, cover_path: exactCover(covers, version.gcd_issue_id) })),
  }));
}
