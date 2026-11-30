// GET  /api/covers/pick — the signed-in member's own books that have no
//      cover on the site: those with candidate covers on file (migration
//      0123) to pick from, and the rest, which wait for a photo of their copy
//      (POST /api/covers/photo).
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
import { blankOnSiteIds, canonicalRowForPick, isOwnLibraryPhoto, openPickBooks, photoBookIds, storagePathForPick } from "@/lib/coverPicks";
import { bookFields, bookOrder, inChunks, issueDetails, toId } from "@/lib/coverPicksServer";

export const runtime = "nodejs";
export const maxDuration = 60;

async function ownedRows(supabase, userId) {
  return fetchAllPages(
    () => supabase.from("user_collections").select("id, gcd_issue_id, user_cover_url").eq("user_id", userId).in("status", OWNED_STATUSES).not("gcd_issue_id", "is", null),
    "id"
  );
}

async function coveredIds(supabase, ids) {
  const rows = await inChunks(ids, (chunk) => fetchAllPages(
    () => supabase.from("canonical_covers").select("id, gcd_issue_id").in("gcd_issue_id", chunk).not("storage_path", "is", null),
    "id"
  ));
  return rows.map((r) => r.gcd_issue_id);
}

export async function GET(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to pick covers for your books." }, { status: 401 });
  try {
    const supabase = getServiceClient();
    const rows = await ownedRows(supabase, user.id);
    const owned = [...new Set(rows.map((r) => toId(r.gcd_issue_id)).filter(Boolean))];
    if (!owned.length) return NextResponse.json({ books: [], photo_books: [] });
    const [candidates, covered, picks] = await Promise.all([
      inChunks(owned, (chunk) => fetchAllPages(
        () => supabase.from("cover_candidates").select("id, gcd_issue_id, source, label, image_url, thumb_url, page_url, is_variant, sort_order").in("gcd_issue_id", chunk),
        "id"
      )),
      coveredIds(supabase, owned),
      fetchAllPages(() => supabase.from("cover_picks").select("id, gcd_issue_id, candidate_id, canonical_cover_id").eq("user_id", user.id), "id"),
    ]);
    const open = openPickBooks({ ownedIssueIds: owned, candidates, coveredIssueIds: covered, pickedIssueIds: picks.map((p) => p.gcd_issue_id) });

    // Books with no exact cover may still show one through the series-level
    // fallbacks, so ask the library route what members actually see. If it
    // can't answer, the photo section is left out rather than guessed.
    const exact = new Set(covered.map(Number));
    let photoIds = [];
    try {
      const blank = await blankOnSiteIds(owned.filter((id) => !exact.has(id)), { baseUrl: new URL(req.url).origin });
      photoIds = photoBookIds({ blankIssueIds: blank, candidateIssueIds: candidates.map((c) => c.gcd_issue_id), picks });
    } catch (blankError) {
      console.error("GET /api/covers/pick: blank check failed:", blankError?.message);
    }

    const details = await issueDetails(supabase, [...open.map((b) => b.gcdIssueId), ...photoIds]);
    const books = open.map((b) => ({
      ...bookFields(b.gcdIssueId, details.get(b.gcdIssueId)),
      candidates: b.candidates.map((c) => ({ id: c.id, source: c.source, label: c.label, thumb_url: c.thumb_url || c.image_url, page_url: c.page_url, is_variant: c.is_variant })),
    })).sort(bookOrder);
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const myPhoto = new Map();
    for (const r of rows) {
      const id = toId(r.gcd_issue_id);
      if (id && !myPhoto.has(id) && isOwnLibraryPhoto(r.user_cover_url, supabaseUrl)) myPhoto.set(id, r.user_cover_url);
    }
    const photoBooks = photoIds.map((id) => ({ ...bookFields(id, details.get(id)), my_photo_url: myPhoto.get(id) ?? null })).sort(bookOrder);
    return NextResponse.json({ books, photo_books: photoBooks, answered: picks.length }, { headers: { "Cache-Control": "private, no-store" } });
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
