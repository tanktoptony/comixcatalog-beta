import { baseIssueNumber } from "@/lib/coverMatch";
import { fetchSeriesCoverRows } from "@/lib/catalog/covers";
import { fetchAllPages } from "@/lib/supabase/fetchAllPages";
import { canonicalPublisher } from "@/lib/publisherNames";
export { parseOrphanId } from "@/lib/orphanId";
import { parseOrphanId } from "@/lib/orphanId";

export async function findOrphanComics(supabase, seriesId, bases) {
  const wanted = new Set((bases ?? []).map((base) => String(base)).filter(Boolean));
  if (!seriesId || !wanted.size) return new Map();
  const rows = await fetchAllPages(() => supabase
    .from("comics")
    .select("id, issue_number, created_at")
    .eq("series_id", seriesId)
    .is("gcd_id", null)
    .is("variant_name", null)
    .eq("review_status", "approved"), "id");
  const found = new Map();
  for (const row of rows) {
    const base = baseIssueNumber(row.issue_number);
    if (!wanted.has(base)) continue;
    const previous = found.get(base);
    if (!previous || new Date(row.created_at || 0) < new Date(previous.created_at || 0)) {
      found.set(base, row);
    }
  }
  return new Map([...found].map(([base, row]) => [base, row.id]));
}

export async function ensureOrphanComic(supabase, id, userId) {
  const parsed = parseOrphanId(id);
  if (!parsed) return { error: "Invalid orphan issue id", status: 400 };
  if (!userId) return { error: "Unauthorized", status: 401 };

  const { data: series, error: seriesError } = await supabase
    .from("series")
    .select("id, gcd_id, title, resolved_publisher_cached, cv_publisher, year_start_cached")
    .eq("gcd_id", parsed.seriesGcdId)
    .single();
  if (seriesError || !series) return { error: "Series not found", status: 404 };

  const [coverRows, gcdIssues] = await Promise.all([
    fetchSeriesCoverRows(supabase, { seriesGcdIds: [parsed.seriesGcdId] }),
    fetchAllPages(() => supabase.from("gcd_issues").select("gcd_id, issue_number")
      .eq("series_gcd_id", parsed.seriesGcdId), "gcd_id"),
  ]);
  const cover = coverRows
    .filter((row) => baseIssueNumber(row.issue_number) === parsed.base && row.storage_path)
    .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0))[0];
  if (!cover) return { error: "Orphan cover not found", status: 404 };
  if (gcdIssues.some((row) => baseIssueNumber(row.issue_number) === parsed.base)) {
    return { error: "This issue is already in the GCD catalog", status: 400 };
  }

  const existing = await findOrphanComics(supabase, series.id, [parsed.base]);
  if (existing.has(parsed.base)) return { comicId: existing.get(parsed.base) };

  const publisher = canonicalPublisher(
    series.resolved_publisher_cached || series.cv_publisher || cover.publisher || ""
  );
  const releaseYear = cover.cover_date
    ? Number(String(cover.cover_date).match(/\d{4}/)?.[0] || 0) || null
    : Number(series.year_start_cached) || Number(cover.series_year) || null;
  const { data: comic, error: insertError } = await supabase.from("comics").insert({
    series_title: series.title,
    issue_number: parsed.base,
    publisher,
    release_year: releaseYear,
    series_id: series.id,
    gcd_id: null,
    variant_name: null,
    review_status: "approved",
    created_by: userId,
  }).select("id").single();
  if (insertError || !comic) throw insertError || new Error("Could not create orphan comic");

  try {
    const image = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/${cover.storage_path}`);
    if (!image.ok) throw new Error(`canonical cover download failed (${image.status})`);
    const bytes = await image.arrayBuffer();
    const imagePath = `${comic.id}.jpg`;
    const upload = await supabase.storage.from("comic-covers").upload(imagePath, bytes, {
      upsert: true,
      contentType: "image/jpeg",
    });
    if (upload.error) throw upload.error;
    const coverInsert = await supabase.from("comic_covers").insert({
      comic_id: comic.id,
      image_path: imagePath,
      uploaded_by: userId,
      is_official: true,
      is_primary: true,
    });
    if (coverInsert.error) throw coverInsert.error;
  } catch (error) {
    console.error("orphan comic cover copy failed:", error);
  }

  const converged = await findOrphanComics(supabase, series.id, [parsed.base]);
  return { comicId: converged.get(parsed.base) || comic.id };
}
