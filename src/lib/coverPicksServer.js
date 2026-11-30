// Server-only reads shared by /api/covers/pick and /api/covers/photo.

const CHUNK = 200;

export const toId = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export async function inChunks(ids, load) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await load(ids.slice(i, i + CHUNK))));
  return out;
}

// Issue number, series and publisher for each issue, from the app series row
// first and the raw GCD mirror when the app row is missing.
export async function issueDetails(supabase, ids) {
  const issues = await inChunks(ids, async (chunk) => {
    const { data, error } = await supabase.from("gcd_issues").select("gcd_id, issue_number, series_gcd_id, base_gcd_issue_id").in("gcd_id", chunk);
    if (error) throw error;
    return data ?? [];
  });
  const seriesIds = [...new Set(issues.map((i) => toId(i.series_gcd_id)).filter(Boolean))];
  const [series, gcdSeries] = await Promise.all([
    inChunks(seriesIds, async (chunk) => {
      const { data, error } = await supabase.from("series").select("gcd_id, title, resolved_publisher_cached, year_start_cached").in("gcd_id", chunk);
      if (error) throw error;
      return data ?? [];
    }),
    inChunks(seriesIds, async (chunk) => {
      const { data, error } = await supabase.from("gcd_series").select("gcd_id, name, year_began").in("gcd_id", chunk);
      if (error) throw error;
      return data ?? [];
    }),
  ]);
  const appSeries = new Map(series.map((s) => [Number(s.gcd_id), s]));
  const rawSeries = new Map(gcdSeries.map((s) => [Number(s.gcd_id), s]));
  const seriesFor = (id) => {
    const a = appSeries.get(Number(id));
    const g = rawSeries.get(Number(id));
    return { name: a?.title ?? g?.name ?? null, year_began: a?.year_start_cached ?? g?.year_began ?? null, publisher: a?.resolved_publisher_cached ?? null };
  };
  return new Map(issues.map((i) => [Number(i.gcd_id), { issue: i, series: seriesFor(i.series_gcd_id) }]));
}

export function bookFields(gcdIssueId, detail) {
  return {
    gcd_issue_id: gcdIssueId,
    series_title: detail?.series?.name ?? "Unknown series",
    series_year: detail?.series?.year_began ?? null,
    publisher: detail?.series?.publisher ?? null,
    issue_number: detail?.issue?.issue_number ?? null,
  };
}

export function bookOrder(a, b) {
  return String(a.series_title).localeCompare(String(b.series_title))
    || String(a.issue_number).localeCompare(String(b.issue_number), undefined, { numeric: true });
}

export function bookTitle(book) {
  const number = book.issue_number ? ` #${book.issue_number}` : "";
  const year = book.series_year ? ` (${book.series_year})` : "";
  return `${book.series_title}${year}${number}`;
}
