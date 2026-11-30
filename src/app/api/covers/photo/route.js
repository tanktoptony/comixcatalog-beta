// POST /api/covers/photo — a member's photo of their own copy becomes the
// cover for a book the site shows blank. multipart form:
//   gcd_issue_id   the book
//   image          a photo (the browser resizes it to a JPEG first), or
//   use_existing=1 reuse the photo already saved on their copy in the library
//
// Only an owner can send one, only while the issue has no cover, at most
// PHOTO_DAILY_LIMIT a day. The photo is re-encoded (EXIF rotation applied,
// all metadata dropped) and read by the cover scanner's model first: a photo
// that isn't a comic cover, or is clearly a different book, is refused.
// Rules live in src/lib/coverPicks.js.

import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import sharp from "sharp";
import { getAuthedUser } from "@/lib/authServer";
import { getServiceClient } from "@/lib/supabase/service";
import { OWNED_STATUSES } from "@/lib/collectionStatus";
import { coverScanConfigStatus } from "@/lib/coverScan";
import { extractCover } from "@/lib/coverScanClaude";
import {
  PHOTO_DAILY_LIMIT, PHOTO_MIN_HEIGHT, blankOnSiteIds, canonicalRowForPhoto, isOwnLibraryPhoto,
  photoCheck, photoCheckMessage, storagePathForPhoto,
} from "@/lib/coverPicks";
import { bookFields, bookTitle, issueDetails, toId } from "@/lib/coverPicksServer";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const fail = (status, error) => NextResponse.json({ error }, { status });

async function hasExactCover(supabase, gcdIssueId) {
  const { data, error } = await supabase.from("canonical_covers").select("id")
    .eq("gcd_issue_id", gcdIssueId).not("storage_path", "is", null).limit(1);
  if (error) throw error;
  return Boolean(data?.length);
}

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return fail(401, "Sign in to add a photo of your copy.");
  const form = await req.formData().catch(() => null);
  if (!form) return fail(400, "Send the book and a photo.");
  const gcdIssueId = toId(form.get("gcd_issue_id"));
  const useExisting = form.get("use_existing") === "1";
  const image = form.get("image");
  if (!gcdIssueId || (!useExisting && !(image && typeof image.arrayBuffer === "function"))) return fail(400, "Send the book and a photo.");
  if (!useExisting && (image.size > MAX_UPLOAD_BYTES || !IMAGE_TYPES.has(image.type))) {
    return fail(400, "Send a JPEG, PNG or WebP photo under 8 MB.");
  }
  const config = coverScanConfigStatus();
  if (config) return fail(503, "Photo checks are down for a moment. Try again soon.");

  try {
    const supabase = getServiceClient();
    const { data: own, error: ownError } = await supabase.from("user_collections").select("id, user_cover_url")
      .eq("user_id", user.id).eq("gcd_issue_id", gcdIssueId).in("status", OWNED_STATUSES).limit(20);
    if (ownError) throw ownError;
    if (!own?.length) return fail(403, "That book is not in your collection.");

    if (await hasExactCover(supabase, gcdIssueId)) return NextResponse.json({ ok: true, added: false, alreadyCovered: true });
    try {
      const blank = await blankOnSiteIds([gcdIssueId], { baseUrl: new URL(req.url).origin });
      if (!blank.length) return NextResponse.json({ ok: true, added: false, alreadyCovered: true });
    } catch (blankError) {
      // The exact check above already passed; an unanswered fallback check
      // only risks a second cover for a book that borrows one.
      console.error("POST /api/covers/photo: blank check failed:", blankError?.message);
    }

    const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
    const { count, error: countError } = await supabase.from("cover_picks").select("id", { count: "exact", head: true })
      .eq("user_id", user.id).is("candidate_id", null).not("canonical_cover_id", "is", null).gte("created_at", dayStart.toISOString());
    if (countError) throw countError;
    if ((count ?? 0) >= PHOTO_DAILY_LIMIT) return fail(429, `That's ${PHOTO_DAILY_LIMIT} photos today, the daily limit. Thank you! Come back tomorrow for the rest.`);

    let bytes;
    if (useExisting) {
      const saved = own.map((r) => r.user_cover_url).find((url) => isOwnLibraryPhoto(url, process.env.NEXT_PUBLIC_SUPABASE_URL));
      if (!saved) return fail(404, "There's no saved photo on your copy. Upload one instead.");
      const res = await fetch(saved, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) return fail(502, "Your saved photo could not be read. Upload one instead.");
      bytes = Buffer.from(await res.arrayBuffer());
    } else {
      bytes = Buffer.from(await image.arrayBuffer());
    }

    let jpg;
    try {
      jpg = await sharp(bytes, { failOn: "error" }).rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
    } catch {
      return fail(400, "That photo couldn't be opened. Try a JPEG or PNG.");
    }
    if (jpg.info.height < PHOTO_MIN_HEIGHT) return fail(400, "That photo is too small. Try one where the cover fills the frame.");

    const details = (await issueDetails(supabase, [gcdIssueId])).get(gcdIssueId);
    if (!details) return fail(404, "We do not have that issue on file.");
    const title = bookTitle(bookFields(gcdIssueId, details));

    let extracted;
    try {
      ({ extracted } = await extractCover(jpg.data.toString("base64"), "image/jpeg"));
    } catch (modelError) {
      console.error("POST /api/covers/photo: cover read failed:", modelError?.message);
      return fail(502, "We couldn't check that photo. Try again in a moment.");
    }
    const check = photoCheck(extracted, { seriesName: details.series.name, issueNumber: details.issue.issue_number });
    if (!check.ok) return fail(422, photoCheckMessage(check, title));

    // Another owner may have filled it while the model was reading.
    if (await hasExactCover(supabase, gcdIssueId)) return NextResponse.json({ ok: true, added: false, alreadyCovered: true });

    const stamp = Date.now();
    const storagePath = storagePathForPhoto({ seriesGcdId: details.issue.series_gcd_id, gcdIssueId, userId: user.id, stamp });
    const webp = await sharp(jpg.data).resize({ width: 400, withoutEnlargement: true }).webp({ quality: 80, smartSubsample: true }).toBuffer();
    const up = await supabase.storage.from("canonical-covers").upload(storagePath, jpg.data, { contentType: "image/jpeg", upsert: false, cacheControl: "31536000" });
    if (up.error) throw up.error;
    const thumb = await supabase.storage.from("cover-thumbs").upload(`w400/${storagePath}.webp`, webp, { contentType: "image/webp", upsert: true, cacheControl: "31536000" });
    if (thumb.error) console.error("POST /api/covers/photo: thumb upload failed:", thumb.error.message);

    const { data: profile, error: profileError } = await supabase.from("profiles").select("username").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    const row = canonicalRowForPhoto({ issue: details.issue, series: details.series, storagePath, username: profile?.username, userId: user.id, stamp });
    const { data: inserted, error: insertError } = await supabase.from("canonical_covers").insert(row).select("id").single();
    if (insertError) throw insertError;

    const { error: pickError } = await supabase.from("cover_picks")
      .upsert({ user_id: user.id, gcd_issue_id: gcdIssueId, candidate_id: null, canonical_cover_id: inserted.id, created_at: new Date().toISOString() }, { onConflict: "user_id,gcd_issue_id" });
    if (pickError) console.error("POST /api/covers/photo: pick record failed:", pickError.message);

    // Cleared before answering, so the page that sent the photo sees the
    // cover on its next read instead of a cached blank.
    const base = toId(details.issue.base_gcd_issue_id) ?? gcdIssueId;
    revalidateTag(`issue:${base}`, { expire: 0 });
    const { error: cacheError } = await supabase.from("library_item_cache").delete().in("cache_key", [`gcd-${gcdIssueId}`, `gcd-${base}`]);
    if (cacheError) console.error("POST /api/covers/photo: cache clear failed:", cacheError.message);
    const coverUrl = supabase.storage.from("canonical-covers").getPublicUrl(storagePath).data?.publicUrl ?? null;
    return NextResponse.json({ ok: true, added: true, cover_url: coverUrl });
  } catch (error) {
    console.error("POST /api/covers/photo failed:", error);
    return fail(500, "Could not save that photo. Try again.");
  }
}
