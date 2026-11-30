// GET  /api/covers/pick — the signed-in member's own books that have no
//      cover on the site but have candidate covers on file (migration 0123).
// POST /api/covers/pick { gcd_issue_id, candidate_id | null } — the member's
//      answer. A candidate is copied into canonical-covers and becomes the
//      issue's cover for everyone; null records "none of these".
//
// Rules live in src/lib/coverPicks.js. Only a member who owns the issue can
// answer for it. Candidate images come from our own table, never the request.

import { NextResponse, after } from "next/server";
import { revalidateTag } from "next/cache";
import sharp from "sharp";
import { getAuthedUser } from "@/lib/authServer";
import { getServiceClient } from "@/lib/supabase/service";
import { fetchAllPages } from "@/lib/supabase/fetchAllPages";
import { OWNED_STATUSES } from "@/lib/collectionStatus";
import { canonicalRowForPick, openPickBooks, storagePathForPick } from "@/lib/coverPicks";

export const runtime = "nodejs";
export const maxDuration = 60;

const CHUNK = 200;
const toId = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

async function inChunks(ids, load) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await load(ids.slice(i, i + CHUNK))));
  return out;
}

async function ownedIssueIds(supabase, userId) {
  const rows = await fetchAllPages(
    () => supabase.from("user_collections").select("id, gcd_issue_id").eq("user_id", userId).in("status", OWNED_STATUSES).not("gcd_issue_id", "is", null),
    "id"
  );
  return [...new Set(rows.map((r) => toId(r.gcd_issue_id)).filter(Boolean))];
}

async function coveredIds(supabase, ids) {
  const rows = await inChunks(ids, (chunk) => fetchAllPages(
    () => supabase.from("canonical_covers").select("id, gcd_issue_id").in("gcd_issue_id", chunk).not("storage_path", "is", null),
    "id"
  ));
  return rows.map((r) => r.gcd_issue_id);
}

async function issueDetails(supabase, ids) {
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

export async function GET(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to pick covers for your books." }, { status: 401 });
  try {
    const supabase = getServiceClient();
    const owned = await ownedIssueIds(supabase, user.id);
    if (!owned.length) return NextResponse.json({ books: [] });
    const candidates = await inChunks(owned, (chunk) => fetchAllPages(
      () => supabase.from("cover_candidates").select("id, gcd_issue_id, source, label, image_url, thumb_url, page_url, is_variant, sort_order").in("gcd_issue_id", chunk),
      "id"
    ));
    const withCandidates = [...new Set(candidates.map((c) => Number(c.gcd_issue_id)))];
    if (!withCandidates.length) return NextResponse.json({ books: [] });
    const [covered, picks] = await Promise.all([
      coveredIds(supabase, withCandidates),
      fetchAllPages(() => supabase.from("cover_picks").select("id, gcd_issue_id").eq("user_id", user.id), "id"),
    ]);
    const open = openPickBooks({ ownedIssueIds: owned, candidates, coveredIssueIds: covered, pickedIssueIds: picks.map((p) => p.gcd_issue_id) });
    const details = await issueDetails(supabase, open.map((b) => b.gcdIssueId));
    const books = open.map((b) => {
      const d = details.get(b.gcdIssueId);
      return {
        gcd_issue_id: b.gcdIssueId,
        series_title: d?.series?.name ?? "Unknown series",
        series_year: d?.series?.year_began ?? null,
        publisher: d?.series?.publisher ?? null,
        issue_number: d?.issue?.issue_number ?? null,
        candidates: b.candidates.map((c) => ({ id: c.id, source: c.source, label: c.label, thumb_url: c.thumb_url || c.image_url, page_url: c.page_url, is_variant: c.is_variant })),
      };
    }).sort((a, b) => String(a.series_title).localeCompare(String(b.series_title)) || String(a.issue_number).localeCompare(String(b.issue_number), undefined, { numeric: true }));
    return NextResponse.json({ books, answered: picks.length }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("GET /api/covers/pick failed:", error);
    return NextResponse.json({ error: "Could not load your books right now." }, { status: 500 });
  }
}

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to pick covers for your books." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const gcdIssueId = toId(body?.gcd_issue_id);
  const candidateId = body?.candidate_id == null ? null : toId(body.candidate_id);
  if (!gcdIssueId || (body?.candidate_id != null && !candidateId)) {
    return NextResponse.json({ error: "Send the book and the cover you picked." }, { status: 400 });
  }
  try {
    const supabase = getServiceClient();
    const { data: own, error: ownError } = await supabase.from("user_collections").select("id")
      .eq("user_id", user.id).eq("gcd_issue_id", gcdIssueId).in("status", OWNED_STATUSES).limit(1);
    if (ownError) throw ownError;
    if (!own?.length) return NextResponse.json({ error: "That book is not in your collection." }, { status: 403 });

    let candidate = null;
    if (candidateId) {
      const { data, error } = await supabase.from("cover_candidates").select("id, gcd_issue_id, source, label, image_url, page_url")
        .eq("id", candidateId).eq("gcd_issue_id", gcdIssueId).maybeSingle();
      if (error) throw error;
      if (!data) return NextResponse.json({ error: "That cover is not one of the choices for this book." }, { status: 404 });
      candidate = data;
    }

    const { data: pick, error: pickError } = await supabase.from("cover_picks")
      .upsert({ user_id: user.id, gcd_issue_id: gcdIssueId, candidate_id: candidateId, created_at: new Date().toISOString() }, { onConflict: "user_id,gcd_issue_id" })
      .select("id").single();
    if (pickError) throw pickError;
    if (!candidate) return NextResponse.json({ ok: true, added: false });

    // Someone may have filled it since the page loaded (another owner, or ingest).
    const { data: existing, error: existingError } = await supabase.from("canonical_covers").select("id")
      .eq("gcd_issue_id", gcdIssueId).not("storage_path", "is", null).limit(1);
    if (existingError) throw existingError;
    if (existing?.length) return NextResponse.json({ ok: true, added: false, alreadyCovered: true });

    const details = (await issueDetails(supabase, [gcdIssueId])).get(gcdIssueId);
    if (!details) return NextResponse.json({ error: "We do not have that issue on file." }, { status: 404 });
    const image = await fetch(candidate.image_url, { headers: { "User-Agent": "Mozilla/5.0 comixcatalog-cover-tool" }, signal: AbortSignal.timeout(20000) });
    if (!image.ok) return NextResponse.json({ error: "That cover could not be downloaded. Pick another, or try again later." }, { status: 502 });
    const jpg = await sharp(Buffer.from(await image.arrayBuffer()), { failOn: "none" }).rotate()
      .resize({ height: 1600, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    const webp = await sharp(jpg).resize({ width: 400, withoutEnlargement: true }).webp({ quality: 80, smartSubsample: true }).toBuffer();
    const storagePath = storagePathForPick({ seriesGcdId: details.issue.series_gcd_id, gcdIssueId, candidateId });
    const up = await supabase.storage.from("canonical-covers").upload(storagePath, jpg, { contentType: "image/jpeg", upsert: true, cacheControl: "31536000" });
    if (up.error) throw up.error;
    await supabase.storage.from("cover-thumbs").upload(`w400/${storagePath}.webp`, webp, { contentType: "image/webp", upsert: true, cacheControl: "31536000" });

    const { data: profile, error: profileError } = await supabase.from("profiles").select("username").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    const row = canonicalRowForPick({ candidate, issue: details.issue, series: details.series, storagePath, username: profile?.username });
    const { data: inserted, error: insertError } = await supabase.from("canonical_covers").insert(row).select("id").single();
    if (insertError) {
      if (insertError.code === "23505") return NextResponse.json({ ok: true, added: false, alreadyCovered: true });
      throw insertError;
    }
    await supabase.from("cover_picks").update({ canonical_cover_id: inserted.id }).eq("id", pick.id);

    const base = toId(details.issue.base_gcd_issue_id) ?? gcdIssueId;
    after(async () => {
      revalidateTag(`issue:${base}`, { expire: 0 });
      await supabase.from("library_item_cache").delete().in("cache_key", [`gcd-${gcdIssueId}`, `gcd-${base}`]);
    });
    return NextResponse.json({ ok: true, added: true });
  } catch (error) {
    console.error("POST /api/covers/pick failed:", error);
    return NextResponse.json({ error: "Could not save that pick. Try again." }, { status: 500 });
  }
}
