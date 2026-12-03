// POST /api/covers/photo — a member's photo of their own copy, saved on that
// copy in their library. multipart form:
//   gcd_issue_id   the book
//   collection_id  which copy (optional: else the first copy with no photo)
//   image          a photo (the browser resizes it to a JPEG first)
//
// The photo shows only on the member's own copy (user_cover_url). The public
// cover stays the sourced one (Tony, 2026-12-02). Owners only. The photo is
// re-encoded (EXIF rotation applied, all metadata such as GPS dropped) and
// stored at comic-covers/library/<collection_id>.jpg, where the library
// editor's own upload goes.

import { NextResponse } from "next/server";
import sharp from "sharp";
import { getAuthedUser } from "@/lib/authServer";
import { getServiceClient } from "@/lib/supabase/service";
import { OWNED_STATUSES } from "@/lib/collectionStatus";
import { PHOTO_MIN_HEIGHT, pickPhotoCopy } from "@/lib/coverPicks";
import { toId } from "@/lib/coverPicksServer";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const fail = (status, error) => NextResponse.json({ error }, { status });

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return fail(401, "Sign in to add a photo of your copy.");
  const form = await req.formData().catch(() => null);
  if (!form) return fail(400, "Send the book and a photo.");
  const gcdIssueId = toId(form.get("gcd_issue_id"));
  const collectionId = String(form.get("collection_id") ?? "").trim() || null;
  const image = form.get("image");
  if (!gcdIssueId || !(image && typeof image.arrayBuffer === "function")) return fail(400, "Send the book and a photo.");
  if (image.size > MAX_UPLOAD_BYTES || !IMAGE_TYPES.has(image.type)) return fail(400, "Send a JPEG, PNG or WebP photo under 8 MB.");

  try {
    const supabase = getServiceClient();
    const { data: own, error: ownError } = await supabase.from("user_collections").select("id, user_cover_url, created_at")
      .eq("user_id", user.id).eq("gcd_issue_id", gcdIssueId).in("status", OWNED_STATUSES)
      .order("created_at", { ascending: true }).limit(50);
    if (ownError) throw ownError;
    const copy = pickPhotoCopy(own, collectionId);
    if (!copy) return fail(403, "That book is not in your collection.");

    let jpg;
    try {
      jpg = await sharp(Buffer.from(await image.arrayBuffer()), { failOn: "error" }).rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
    } catch {
      return fail(400, "That photo couldn't be opened. Try a JPEG or PNG.");
    }
    if (jpg.info.height < PHOTO_MIN_HEIGHT) return fail(400, "That photo is too small. Try one where the cover fills the frame.");

    const path = `library/${copy.id}.jpg`;
    const up = await supabase.storage.from("comic-covers").upload(path, jpg.data, { contentType: "image/jpeg", upsert: true });
    if (up.error) throw up.error;
    const publicUrl = supabase.storage.from("comic-covers").getPublicUrl(path).data?.publicUrl;
    if (!publicUrl) throw new Error("no public url for the photo");
    // Cache-bust, as the library editor's upload does, so a replaced photo
    // shows at once.
    const url = `${publicUrl}?t=${Date.now()}`;
    const { data: saved, error: saveError } = await supabase.from("user_collections").update({ user_cover_url: url })
      .eq("id", copy.id).eq("user_id", user.id).select("id").maybeSingle();
    if (saveError) throw saveError;
    if (!saved) return fail(404, "That copy is no longer in your collection.");
    return NextResponse.json({ ok: true, collection_id: copy.id, user_cover_url: url });
  } catch (error) {
    console.error("POST /api/covers/photo failed:", error);
    return fail(500, "Could not save that photo. Try again.");
  }
}
