// Settles open book requests whose barcode names exactly one issue on file.
// Rules: src/lib/requestBarcode.js. Called by scripts/generateRequestedGap.js
// on every hourly cover-ingest run, before the title matching, so a request
// resolved here never sends the ingester after a title.
//
// For each open request with a typed barcode or a photo:
//   1. the barcode: the request's own if it is a full read, else read off the photo
//   2. every issue on file with that barcode (gcd_issue_details.barcode and
//      accepted issue_printings.upc)
//   3. exactly one, with a title that agrees: link the request (already_there),
//      tell the member, and for a book they had in hand add it to their
//      library as owned, labelled with its version, with their photo on that
//      copy (never on the public cover; Tony, 2026-12-02).
// Anything else stays open for /admin/review, untouched.

import sharp from "sharp";
import { addsToLibrary, fullBarcode, pickBarcodeIssue } from "../../src/lib/requestBarcode.js";
import { labelForVersion } from "../../src/lib/copyVersion.js";
import { planAdd } from "../../src/lib/libraryMutations.js";
import { OWNED_STATUSES } from "../../src/lib/collectionStatus.js";
import { PHOTO_MIN_HEIGHT, pickPhotoCopy } from "../../src/lib/coverPicks.js";
import { notifyRequestDone } from "../../src/lib/reviewQueueNotify.js";
import { readPhotoBarcode } from "./readPhotoBarcode.js";

const MAX_PER_RUN = 50;

function check(result, label) {
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  return result.data;
}

async function downloadPhoto(db, path) {
  const { data, error } = await db.storage.from("cover-scans").download(path);
  if (error) throw new Error(`photo download ${path}: ${error.message}`);
  return Buffer.from(await data.arrayBuffer());
}

async function issuesWithBarcode(db, code) {
  const [details, printings] = await Promise.all([
    db.from("gcd_issue_details").select("gcd_issue_id").eq("barcode", code).limit(10),
    db.from("issue_printings").select("gcd_issue_id").eq("status", "accepted").eq("upc", code).limit(10),
  ]);
  const ids = [...new Set([...check(details, "barcode lookup"), ...check(printings, "printing lookup")]
    .map((row) => Number(row.gcd_issue_id)).filter(Number.isInteger))];
  if (!ids.length) return [];
  const issues = check(await db.from("gcd_issues").select("gcd_id, series_gcd_id, base_gcd_issue_id, variant_name").in("gcd_id", ids), "issue lookup");
  const seriesIds = [...new Set(issues.map((issue) => issue.series_gcd_id))];
  const series = check(await db.from("gcd_series").select("gcd_id, name").in("gcd_id", seriesIds), "series lookup");
  const nameOf = new Map(series.map((row) => [row.gcd_id, row.name]));
  return issues.map((issue) => ({ ...issue, gcd_issue_id: issue.gcd_id, series_name: nameOf.get(issue.series_gcd_id) ?? "" }));
}

async function versionLabel(db, issue) {
  const { data } = await db.from("gcd_issue_details").select("variant_name").eq("gcd_issue_id", issue.gcd_id).maybeSingle();
  return labelForVersion({ gcdId: issue.gcd_id, baseGcdId: issue.base_gcd_issue_id ?? issue.gcd_id, variantName: issue.variant_name || data?.variant_name });
}

// Puts the book in the member's library (or turns a wantlist row into an
// owned copy) and their photo on a copy that has no picture yet.
async function addToLibrary(db, request, issue, photo) {
  const rows = check(await db.from("user_collections").select("id, status, variant_label, user_cover_url, created_at")
    .eq("user_id", request.user_id).eq("gcd_issue_id", issue.gcd_id), "library read");
  const plan = planAdd(rows, { status: "owned" });
  let added = false;
  if (plan.inserts.length) {
    check(await db.from("user_collections").insert({ user_id: request.user_id, gcd_issue_id: issue.gcd_id, comic_id: null, status: "owned", variant_label: await versionLabel(db, issue) }).select("id").single(), "library insert");
    added = true;
  } else if (plan.updates.length) {
    check(await db.from("user_collections").update(plan.updates[0].patch).eq("id", plan.updates[0].id).eq("user_id", request.user_id).select("id").single(), "library update");
    added = true;
  }
  if (!photo) return { added, photo: false };

  const owned = check(await db.from("user_collections").select("id, user_cover_url, created_at")
    .eq("user_id", request.user_id).eq("gcd_issue_id", issue.gcd_id).in("status", OWNED_STATUSES)
    .order("created_at", { ascending: true }), "copy read");
  const copy = pickPhotoCopy(owned);
  if (!copy || copy.user_cover_url) return { added, photo: false };
  const jpg = await sharp(photo, { failOn: "none" }).rotate()
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
  if (jpg.info.height < PHOTO_MIN_HEIGHT) return { added, photo: false };
  const path = `library/${copy.id}.jpg`;
  check(await db.storage.from("comic-covers").upload(path, jpg.data, { contentType: "image/jpeg", upsert: true }), "photo upload");
  const publicUrl = db.storage.from("comic-covers").getPublicUrl(path).data?.publicUrl;
  if (!publicUrl) throw new Error("no public url for the photo");
  check(await db.from("user_collections").update({ user_cover_url: `${publicUrl}?t=${Date.now()}` }).eq("id", copy.id).eq("user_id", request.user_id), "photo save");
  return { added, photo: true };
}

// requests: open catalog_requests rows (id, user_id, title, issue_number,
// barcode, photo_path, source). Returns the ids it resolved.
export async function resolveRequestBarcodes(db, requests, { apply = false, log = console.log } = {}) {
  const resolved = new Set();
  const candidates = requests.filter((request) => fullBarcode(request.barcode) || request.photo_path).slice(0, MAX_PER_RUN);
  for (const request of candidates) {
    const asked = `${request.title}${request.issue_number ? ` #${request.issue_number}` : ""}`;
    try {
      let code = fullBarcode(request.barcode);
      let photo = null;
      if (request.photo_path) photo = await downloadPhoto(db, request.photo_path);
      if (!code && photo) code = await readPhotoBarcode(photo);
      if (!code) { log(`Barcode: none read for ${asked}`); continue; }

      const hits = await issuesWithBarcode(db, code);
      const pick = pickBarcodeIssue(request, hits);
      if (!pick.gcdIssueId) { log(`Barcode: ${code} for ${asked} left for review (${pick.reason})`); continue; }
      const issue = hits.find((hit) => hit.gcd_id === pick.gcdIssueId);
      if (!apply) { log(`Barcode: would resolve ${asked} to gcd ${issue.gcd_id} (${issue.series_name}) by ${code}`); resolved.add(request.id); continue; }

      const { data: series } = await db.from("series").select("id").eq("gcd_id", issue.series_gcd_id).maybeSingle();
      const done = check(await db.from("catalog_requests").update({
        status: "already_there",
        resolved_gcd_issue_id: issue.gcd_id,
        resolved_series_id: series?.id ?? null,
        resolved_note: `auto: barcode ${code}`,
        resolved_at: new Date().toISOString(),
        barcode: request.barcode || code,
      }).eq("id", request.id).eq("status", "open").select("id"), "request update");
      if (!done.length) continue; // resolved by hand meanwhile
      resolved.add(request.id);
      await notifyRequestDone(db, request, issue.gcd_id);
      const library = addsToLibrary(request) ? await addToLibrary(db, request, issue, photo) : { added: false, photo: false };
      log(`Barcode: resolved ${asked} to gcd ${issue.gcd_id} (${issue.series_name}) by ${code}${library.added ? ", added to library" : ""}${library.photo ? ", photo on their copy" : ""}`);
    } catch (error) {
      log(`Barcode: ${asked} failed, left for review: ${error.message}`);
    }
  }
  return resolved;
}
