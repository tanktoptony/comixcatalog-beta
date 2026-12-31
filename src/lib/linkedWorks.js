// The run a trade collects, for search. A trade titled the way its cover
// prints ("Star Wars: Princess Leia") can match a search its own run doesn't:
// GCD files Marvel's Star Wars monthlies without the banner ("Princess Leia",
// 2015, 5 issues). annie (2026-12-31) found only the one-book trade and no
// #2-5. Links come from series_editions (scripts/buildSeriesEditions.js).

export const LINKED_WORK_SCAN = 100;
export const LINKED_WORK_COLUMNS =
  "id, gcd_id, title, issue_count_cached, year_start_cached, year_end_cached, resolved_publisher_cached, featured_cover_path_cached, us_market, reprint_count";

// rows: search candidates with gcd_id, best first. Returns a Map of edition
// gcd_id -> the series row (LINKED_WORK_COLUMNS) of the run it collects, for
// editions among the first `scan` rows whose run is not already in rows.
export async function loadLinkedWorks(supabase, rows, { scan = LINKED_WORK_SCAN } = {}) {
  const present = new Set((rows ?? []).map((row) => Number(row.gcd_id)).filter(Number.isFinite));
  const editionIds = [...new Set((rows ?? []).slice(0, scan).map((row) => Number(row.gcd_id)).filter(Number.isFinite))];
  if (!editionIds.length) return new Map();
  const { data: links, error } = await supabase.from("series_editions")
    .select("edition_gcd_id, work_gcd_id")
    .eq("role", "collected")
    .in("edition_gcd_id", editionIds);
  if (error) throw error;
  const wanted = (links ?? []).filter((link) => !present.has(Number(link.work_gcd_id)));
  if (!wanted.length) return new Map();
  const { data: works, error: worksError } = await supabase.from("series")
    .select(LINKED_WORK_COLUMNS)
    .in("gcd_id", [...new Set(wanted.map((link) => Number(link.work_gcd_id)))]);
  if (worksError) throw worksError;
  const byGcd = new Map((works ?? []).map((row) => [Number(row.gcd_id), row]));
  const out = new Map();
  for (const link of wanted) {
    const work = byGcd.get(Number(link.work_gcd_id));
    if (work) out.set(Number(link.edition_gcd_id), work);
  }
  return out;
}

// Puts each linked run just ahead of the first trade that brought it in.
// toRow shapes a series row like the list's rows; extra(edition) adds
// fields copied from the trade (a search score, say).
export function insertLinkedWorks(rows, worksByEdition, toRow = (work) => work, extra = () => ({})) {
  if (!worksByEdition?.size) return rows;
  const added = new Set();
  const out = [];
  for (const row of rows) {
    const work = worksByEdition.get(Number(row.gcd_id));
    if (work && !added.has(Number(work.gcd_id))) {
      added.add(Number(work.gcd_id));
      out.push({ ...toRow(work), ...extra(row) });
    }
    out.push(row);
  }
  return out;
}
