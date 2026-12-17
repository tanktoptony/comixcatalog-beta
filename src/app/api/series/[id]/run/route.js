import { NextResponse } from "next/server";
import { CDN_CACHE_SHORT } from "@/lib/cdnCache";
import { getSeriesData } from "@/lib/pageData";
import { runFromSeries } from "@/lib/seriesRun";

// GET /api/series/<series uuid>/run: the issue page's run strip. Every issue
// of the series as { id, n, year, cover thumb }, read from the same cached
// payload the series page renders (src/lib/seriesRun.js).
export async function GET(_req, context) {
  const { id } = await context.params;
  if (!id || typeof id !== "string" || id.length > 80) {
    return NextResponse.json({ issues: [] }, { status: 404 });
  }
  // null = not found or the read failed; either way the strip stays hidden.
  const series = await getSeriesData(id);
  if (!series) return NextResponse.json({ issues: [] }, { status: 404 });
  const issues = runFromSeries(series);
  return NextResponse.json(
    { series: { id: series.id, title: series.title, year_start: series.year_start ?? null }, issues },
    { headers: CDN_CACHE_SHORT }
  );
}
