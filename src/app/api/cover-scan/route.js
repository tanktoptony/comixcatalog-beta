import { NextResponse } from "next/server";
import { imageSize } from "@/lib/imageSize";
import { getAuthedUser } from "@/lib/authServer";
import { getServiceClient } from "@/lib/supabase/service";
import { capStatus, scanUsage, scanWasFree, coverScanConfigStatus, coverScanModelFailure, coverScanOutcome, COVER_SCAN_MODEL, scanResultHasIssue, scanImageTooSmall, scanTitleReadings, tooSmallMessage } from "@/lib/coverScan";
import { extractCover } from "@/lib/coverScanClaude";
import { findCandidates } from "@/lib/coverScanCandidates";
import { isOwnedStatus } from "@/lib/collectionStatus";
import { loadCollectorPlus } from "@/lib/collectorPlusServer";
import { PLUS_DAILY_SCANS } from "@/lib/collectorPlus";

export const runtime = "nodejs";
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const configuredGlobalCap = Number.parseInt(process.env.COVER_SCAN_GLOBAL_DAILY_CAP || "1500", 10);
const GLOBAL_DAILY_CAP = Number.isFinite(configuredGlobalCap) && configuredGlobalCap > 0 ? configuredGlobalCap : 1500;

async function quota(supabase, user) {
  const userId = user.id;
  const { perks } = await loadCollectorPlus(supabase, user);
  const start = new Date(); start.setUTCHours(0, 0, 0, 0);
  const today = () => supabase.from("cover_scans").select("id", { count: "exact", head: true })
    .eq("user_id", userId).gte("created_at", start.toISOString());
  const [counted, notInCatalog] = await Promise.all([
    today().not("outcome", "in", '("capped","error","not_in_catalog")'),
    today().eq("outcome", "not_in_catalog"),
  ]);
  if (counted.error) throw counted.error;
  if (notInCatalog.error) throw notInCatalog.error;
  const status = capStatus(scanUsage(counted.count ?? 0, notInCatalog.count ?? 0), perks);
  return { ...status, perks, notInCatalog: notInCatalog.count ?? 0 };
}

export async function GET(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to scan a cover." }, { status: 401 });
  try {
    const current = await quota(getServiceClient(), user);
    return NextResponse.json({ quota: current });
  } catch (error) {
    console.error("cover scan quota failed", error);
    return NextResponse.json({ error: "Could not check your scan limit." }, { status: 503 });
  }
}

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to scan a cover." }, { status: 401 });
  const supabase = getServiceClient();
  let current;
  try { current = await quota(supabase, user); } catch (error) { console.error("cover scan quota failed", error); return NextResponse.json({ error: "Could not check your scan limit." }, { status: 503 }); }
  if (!current.allowed) {
    const { error: cappedError } = await supabase.from("cover_scans").insert({ user_id: user.id, outcome: "capped" });
    if (cappedError) console.error("cover scan capped log failed", cappedError);
    const resetAt = new Date(); resetAt.setUTCDate(resetAt.getUTCDate() + 1); resetAt.setUTCHours(0, 0, 0, 0);
    const upsell = current.perks ? "" : ` Collector+ members get ${PLUS_DAILY_SCANS} a day.`;
    return NextResponse.json({ error: `You have used today’s cover scans. Try again after the daily reset.${upsell}`, reset_at: resetAt.toISOString(), quota: current }, { status: 429 });
  }
  const globalStart = new Date(); globalStart.setUTCHours(0, 0, 0, 0);
  const { count: globalCount, error: globalError } = await supabase.from("cover_scans")
    .select("id", { count: "exact", head: true }).gte("created_at", globalStart.toISOString());
  if (globalError) {
    console.error("cover scan global quota failed", globalError);
    return NextResponse.json({ error: "Could not check cover scanning capacity." }, { status: 503 });
  }
  if ((globalCount ?? 0) >= GLOBAL_DAILY_CAP) {
    console.error("cover scan global daily cap reached", { count: globalCount, cap: GLOBAL_DAILY_CAP });
    return NextResponse.json({ error: "Cover scanning is at capacity for today. Try again tomorrow." }, { status: 429 });
  }
  const unavailable = coverScanConfigStatus();
  if (unavailable) { console.error("POST /api/cover-scan: missing ANTHROPIC_API_KEY"); return NextResponse.json({ error: unavailable.error }, { status: unavailable.status }); }
  const form = await req.formData();
  const image = form.get("image");
  if (!(image instanceof File) || !IMAGE_TYPES.has(image.type)) return NextResponse.json({ error: "Choose a JPEG, PNG, or WebP image." }, { status: 415 });
  if (!image.size || image.size >= MAX_IMAGE_BYTES) return NextResponse.json({ error: "That image is too large. Please choose one under 4 MB." }, { status: 413 });
  const bytes = Buffer.from(await image.arrayBuffer());
  // A thumbnail can't be read by anyone: say so before spending a scan on it.
  const size = imageSize(bytes);
  if (size && scanImageTooSmall(size.width, size.height)) {
    return NextResponse.json({ error: tooSmallMessage(size.width, size.height), outcome: "too_small", quota: current }, { status: 422 });
  }
  const scanId = crypto.randomUUID();
  const storagePath = `${user.id}/${scanId}.jpg`;
  let uploaded = false;
  try {
    const { error: uploadError } = await supabase.storage.from("cover-scans").upload(storagePath, bytes, { contentType: image.type, upsert: false });
    if (uploadError) throw uploadError;
    uploaded = true;
    const { extracted, usage } = await extractCover(bytes.toString("base64"), image.type);
    // A hedged title ("X (X: Y? unclear)") can match nothing as read; then
    // it is tried again without the aside.
    let candidates = [];
    if (extracted.is_comic_cover) {
      const readings = scanTitleReadings(extracted.series_title);
      for (const title of readings.length ? readings : [extracted.series_title]) {
        candidates = await findCandidates(supabase, { ...extracted, series_title: title });
        if (candidates.length) break;
      }
    }
    const outcome = coverScanOutcome(extracted, candidates);
    const { error: insertError } = await supabase.from("cover_scans").insert({ id: scanId, user_id: user.id, storage_path: storagePath, model: COVER_SCAN_MODEL, extracted, candidates, outcome, input_tokens: usage?.input_tokens ?? null, output_tokens: usage?.output_tokens ?? null });
    if (insertError) throw insertError;
    const free = scanWasFree(outcome, current.notInCatalog);
    const nextQuota = capStatus(free ? current.used : current.used + 1, current.perks);
    return NextResponse.json({ scan_id: scanId, outcome, extracted, candidates, quota: nextQuota, free });
  } catch (error) {
    console.error("POST /api/cover-scan failed", error);
    const failure = error?.status === 503
      ? { status: 503, outcome: "error", error: "Cover scanning is temporarily unavailable." }
      : coverScanModelFailure();
    const { error: logError } = await supabase.from("cover_scans").insert({ id: scanId, user_id: user.id, storage_path: uploaded ? storagePath : null, model: COVER_SCAN_MODEL, outcome: "error" });
    if (logError) console.error("cover scan error log failed", logError);
    return NextResponse.json({ error: failure.error, outcome: failure.outcome }, { status: failure.status });
  }
}

export async function PATCH(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json();
  if (!body.scan_id || !Number.isInteger(Number(body.gcd_issue_id))) return NextResponse.json({ error: "Invalid selection" }, { status: 400 });
  const supabase = getServiceClient();
  const attaching = Boolean(body.collection_id);
  const { data: scan, error: scanError } = await supabase.from("cover_scans").select("id, candidates, storage_path").eq("id", body.scan_id).eq("user_id", user.id).maybeSingle();
  if (scanError) { console.error("PATCH /api/cover-scan lookup failed", scanError); return NextResponse.json({ error: "Could not record selection" }, { status: 500 }); }
  if (!scan) return NextResponse.json({ error: "Scan not found" }, { status: 404 });
  if (!scanResultHasIssue(scan.candidates, body.gcd_issue_id)) return NextResponse.json({ error: "That issue was not a scan result" }, { status: 400 });
  if (attaching) {
    if (!scan.storage_path) return NextResponse.json({ error: "This scan has no photo" }, { status: 422 });
    const { data: collection, error: collectionError } = await supabase.from("user_collections")
      .select("id, status, gcd_issue_id").eq("id", body.collection_id).eq("user_id", user.id).maybeSingle();
    if (collectionError) { console.error("PATCH /api/cover-scan collection lookup failed", collectionError); return NextResponse.json({ error: "Could not check that copy" }, { status: 500 }); }
    if (!collection) return NextResponse.json({ error: "Collection copy not found" }, { status: 404 });
    if (Number(collection.gcd_issue_id) !== Number(body.gcd_issue_id)) return NextResponse.json({ error: "That copy is for a different issue" }, { status: 400 });
    if (!isOwnedStatus(collection.status)) return NextResponse.json({ error: "That copy is not owned" }, { status: 409 });
    try {
      const { data: photo, error: downloadError } = await supabase.storage.from("cover-scans").download(scan.storage_path);
      if (downloadError || !photo) throw downloadError ?? new Error("Scan photo was empty");
      const path = `library/${collection.id}.jpg`;
      const { error: uploadError } = await supabase.storage.from("comic-covers").upload(path, photo, { upsert: true, contentType: "image/jpeg" });
      if (uploadError) throw uploadError;
      const { data: publicData } = supabase.storage.from("comic-covers").getPublicUrl(path);
      if (!publicData?.publicUrl) throw new Error("Could not resolve public cover URL");
      const userCoverUrl = `${publicData.publicUrl}?t=${Date.now()}`;
      const { data: updated, error: updateError } = await supabase.from("user_collections").update({ user_cover_url: userCoverUrl })
        .eq("id", collection.id).eq("user_id", user.id).select("id").maybeSingle();
      if (updateError) throw updateError;
      if (!updated) return NextResponse.json({ error: "Collection copy not found" }, { status: 404 });
      const { error: choiceError } = await supabase.from("cover_scans").update({ chosen_gcd_issue_id: Number(body.gcd_issue_id) })
        .eq("id", body.scan_id).eq("user_id", user.id);
      if (choiceError) throw choiceError;
      return NextResponse.json({ ok: true, user_cover_url: userCoverUrl });
    } catch (error) {
      console.error("PATCH /api/cover-scan attach failed", error);
      return NextResponse.json({ error: "Could not save this photo to your copy" }, { status: 500 });
    }
  }
  const { data, error } = await supabase.from("cover_scans").update({ chosen_gcd_issue_id: Number(body.gcd_issue_id) }).eq("id", body.scan_id).eq("user_id", user.id).select("id").maybeSingle();
  if (error) { console.error("PATCH /api/cover-scan failed", error); return NextResponse.json({ error: "Could not record selection" }, { status: 500 }); }
  if (!data) return NextResponse.json({ error: "Scan not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
