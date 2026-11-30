// Loads candidate covers for members' blank books into cover_candidates
// (migration 0123), with a 240px WebP thumb in the public cover-thumbs
// bucket at candidates/<hash>.webp so the pick page never hotlinks shops.
//
// Input: a JSON array of books, each { gcd: <gcd issue id>, cands: [{ src:
// "cv"|"shop", label, img, url, variant }] }, as written by the candidate
// finders (ComicVine volumes the matcher missed, comic shop storefront
// search, hand-found pages).
//
// Usage:
//   node scripts/seedCoverCandidates.js --in=<books.json>            # dry run
//   node scripts/seedCoverCandidates.js --in=<books.json> --apply

import dotenv from "dotenv";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";

dotenv.config({ path: ".env.local", quiet: true });
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=") ?? null;
const APPLY = process.argv.includes("--apply");
const input = option("in");
if (!input) throw new Error("--in=<books.json> is required");

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const PUBLIC = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/cover-thumbs/`;
const books = JSON.parse(readFileSync(input, "utf8"));

async function thumbFor(url) {
  const name = `candidates/${crypto.createHash("sha1").update(url).digest("hex").slice(0, 20)}.webp`;
  const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 comixcatalog-cover-tool" }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) return null;
  const webp = await sharp(Buffer.from(await response.arrayBuffer()), { failOn: "none" }).rotate()
    .resize({ width: 240, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
  const { error } = await supabase.storage.from("cover-thumbs").upload(name, webp, { contentType: "image/webp", upsert: true, cacheControl: "31536000" });
  if (error) throw error;
  return `${PUBLIC}${name}`;
}

let rows = 0;
let skipped = 0;
for (const book of books) {
  const gcd = Number(book.gcd);
  if (!Number.isInteger(gcd) || !book.cands?.length) continue;
  for (const [index, c] of book.cands.entries()) {
    if (!/^https:\/\//.test(String(c.img))) { skipped++; continue; }
    const row = {
      gcd_issue_id: gcd,
      source: c.src === "cv" ? "comicvine" : "retailer",
      label: String(c.label || "").slice(0, 300),
      image_url: c.img,
      page_url: /^https:\/\//.test(String(c.url)) ? c.url : null,
      is_variant: Boolean(c.variant),
      sort_order: index,
    };
    rows++;
    if (!APPLY) continue;
    try {
      row.thumb_url = await thumbFor(c.img);
    } catch (error) {
      console.log(`thumb failed for ${gcd}: ${String(error).slice(0, 120)}`);
    }
    if (!row.thumb_url) { skipped++; rows--; continue; }
    const { error } = await supabase.from("cover_candidates").upsert(row, { onConflict: "gcd_issue_id,image_url" });
    if (error) throw error;
  }
}
console.log(`${APPLY ? "Stored" : "Would store"} ${rows} candidates for ${books.filter((b) => b.cands?.length).length} books (${skipped} skipped).`);
