import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { getServiceClient } from "@/lib/supabase/service";
import { resolveImportRows } from "@/lib/import/resolveRows";
import { matchFitsYear, pickRequestMatch, requestCheckRows } from "@/lib/requestCheck";
import { isUnnumberedIssue } from "@/lib/issueNumberLabel";
import { resolveCovers } from "@/lib/catalog/covers";
import { bestYearFor } from "@/lib/years";

// "Is this it?" before a book request is sent (src/lib/requestCheck.js).
// Reads only. Unlike /api/import/resolve it logs nothing to import_misses:
// a request that finds nothing here is a request, not an import miss.
export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to request a book." }, { status: 401 });
  const body = await req.json().catch(() => null);
  const rows = requestCheckRows(body ?? {});
  if (!rows.length) return NextResponse.json({ match: null });

  const supabase = getServiceClient();
  try {
    const match = pickRequestMatch(await resolveImportRows(supabase, rows));
    if (!match) return NextResponse.json({ match: null });

    const [{ data: issue }, { data: series }] = await Promise.all([
      supabase.from("gcd_issues")
        .select("gcd_id, series_gcd_id, issue_number, publication_date, key_date")
        .eq("gcd_id", Number(match.gcd_issue_id)).maybeSingle(),
      supabase.from("series")
        .select("title, year_start_cached, year_end_cached, resolved_publisher_cached")
        .eq("gcd_id", Number(match.series_gcd_id)).maybeSingle(),
    ]);
    const year = issue ? bestYearFor(issue) : null;
    if (!issue || !matchFitsYear({ typedYear: body?.year, matchYear: year, unnumbered: isUnnumberedIssue(issue.issue_number), typedNumber: body?.issue_number })) {
      return NextResponse.json({ match: null });
    }
    let coverPath = null;
    if (issue && series) {
      const covers = await resolveCovers(supabase, [{
        gcd_issue_id: issue.gcd_id,
        series_gcd_id: issue.series_gcd_id,
        series_title: series.title,
        issue_number: issue.issue_number,
        year,
        series_year_start: series.year_start_cached,
        series_year_end: series.year_end_cached,
        publisher: series.resolved_publisher_cached,
      }]).catch(() => new Map());
      const storagePath = covers.get(issue.gcd_id)?.storage_path ?? null;
      if (storagePath) coverPath = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${storagePath}`;
    }
    return NextResponse.json({
      match: {
        gcd_issue_id: Number(match.gcd_issue_id),
        label: match.label,
        publisher: series?.resolved_publisher_cached ?? null,
        year,
        cover_path: coverPath,
      },
    });
  } catch (error) {
    // The check only helps; the form sends the request if it fails.
    console.error("catalog request check failed", error);
    return NextResponse.json({ match: null, error: "check_failed" });
  }
}
