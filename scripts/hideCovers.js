#!/usr/bin/env node
// Take covers off the site, or put them back (migration 0131).
//
//   node scripts/hideCovers.js --covers=<canonical_covers ids> [--variants=<cover_variants ids>] [--apply]
//   node scripts/hideCovers.js --from=<sweep results.json> [--verdicts=nudity] [--apply]
//   node scripts/hideCovers.js --unhide --ids=<hidden_covers ids or original row ids> [--apply]
//   node scripts/hideCovers.js --unhide --all [--apply]
//   node scripts/hideCovers.js --list
//   node scripts/hideCovers.js --reclear [--apply]   (clear references to every hidden image again)
//
// Dry run unless --apply. Hiding a cover:
//   1. copies its image and 400px thumb into the private hidden-covers bucket,
//   2. archives the row (and every variant image under it) in hidden_covers,
//   3. deletes the rows from cover_variants / canonical_covers (the 0067
//      triggers clear stored series card picks),
//   4. removes the public files, blanks listing snapshots and featured covers
//      that used the file, and drops the library card cache for the issue.
// The 0131 triggers and the ingester then refuse to bring it back.
// Putting one back reverses each step.

import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PUBLIC_BUCKET, THUMB_BUCKET, PRIVATE_BUCKET, thumbPath, privatePaths,
  hiddenRecord, listingUsesPath, cacheKeysFor, idsToHide,
} from "./lib/hiddenCovers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function loadEnv() {
  for (const file of [".env.local", "../.env.local"]) {
    const p = path.resolve(__dirname, "..", file);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
    }
  }
}
loadEnv();

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));
const APPLY = Boolean(args.apply);
const list = (v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

async function must(promise, what) {
  const { data, error } = await promise;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

async function ensurePrivateBucket() {
  const { data } = await sb.storage.getBucket(PRIVATE_BUCKET);
  if (data) {
    if (data.public) throw new Error(`${PRIVATE_BUCKET} bucket is public; refusing to use it`);
    return;
  }
  const { error } = await sb.storage.createBucket(PRIVATE_BUCKET, { public: false });
  if (error && !/exist/i.test(error.message)) throw new Error(`create bucket: ${error.message}`);
}

async function moveFile(fromBucket, fromPath, toBucket, toPath) {
  if (!fromPath || !toPath) return "none";
  const { data, error } = await sb.storage.from(fromBucket).download(fromPath);
  if (error || !data) return "missing";
  const body = Buffer.from(await data.arrayBuffer());
  const { error: upErr } = await sb.storage.from(toBucket).upload(toPath, body, { upsert: true, contentType: data.type || "application/octet-stream" });
  if (upErr) throw new Error(`upload ${toBucket}/${toPath}: ${upErr.message}`);
  const { error: rmErr } = await sb.storage.from(fromBucket).remove([fromPath]);
  if (rmErr) throw new Error(`remove ${fromBucket}/${fromPath}: ${rmErr.message}`);
  return "moved";
}

async function stashFiles(storagePath) {
  const priv = privatePaths(storagePath);
  if (!priv) return { original: "none", thumb: "none" };
  return {
    original: await moveFile(PUBLIC_BUCKET, storagePath, PRIVATE_BUCKET, priv.original),
    thumb: await moveFile(THUMB_BUCKET, thumbPath(storagePath), PRIVATE_BUCKET, priv.thumb),
  };
}

async function restoreFiles(storagePath) {
  const priv = privatePaths(storagePath);
  if (!priv) return { original: "none", thumb: "none" };
  return {
    original: await moveFile(PRIVATE_BUCKET, priv.original, PUBLIC_BUCKET, storagePath),
    thumb: await moveFile(PRIVATE_BUCKET, priv.thumb, THUMB_BUCKET, thumbPath(storagePath)),
  };
}

async function clearReferences(storagePaths, gcdIssueIds) {
  const paths = storagePaths.filter(Boolean);
  let listings = 0;
  let featured = 0;
  let copyCovers = 0;
  for (const p of paths) {
    const rows = await must(sb.from("listings").select("id, cover_path").like("cover_path", `%${p}`), "listings lookup");
    const ids = rows.filter((r) => listingUsesPath(r.cover_path, p)).map((r) => r.id);
    if (ids.length) {
      await must(sb.from("listings").update({ cover_path: null }).in("id", ids), "listings update");
      listings += ids.length;
    }
    // "Pick your cover" saves a catalog image URL on the member's copy; their own
    // photos live in another bucket and never match.
    const copies = await must(sb.from("user_collections").select("id, user_cover_url").like("user_cover_url", `%/${PUBLIC_BUCKET}/${p}`), "copy cover lookup");
    const copyIds = copies.filter((r) => listingUsesPath(r.user_cover_url, p)).map((r) => r.id);
    if (copyIds.length) {
      await must(sb.from("user_collections").update({ user_cover_url: null }).in("id", copyIds), "copy cover update");
      copyCovers += copyIds.length;
    }
    const series = await must(sb.from("series").select("id").eq("featured_cover_path_cached", p), "featured lookup");
    if (series.length) {
      await must(sb.from("series").update({ featured_cover_path_cached: null }).in("id", series.map((s) => s.id)), "featured update");
      featured += series.length;
    }
  }
  const keys = cacheKeysFor(gcdIssueIds);
  for (let i = 0; i < keys.length; i += 200) await must(sb.from("library_item_cache").delete().in("cache_key", keys.slice(i, i + 200)), "card cache delete");
  return { listings, featured, copyCovers, cacheKeys: keys.length };
}

async function hide(coverIds, variantIds) {
  const covers = coverIds.length ? await must(sb.from("canonical_covers").select("*").in("id", coverIds), "cover lookup") : [];
  const underCovers = covers.length ? await must(sb.from("cover_variants").select("*").in("canonical_cover_id", covers.map((c) => c.id)), "variant lookup") : [];
  const loneVariants = variantIds.length ? await must(sb.from("cover_variants").select("*").in("id", variantIds), "variant lookup") : [];
  const variants = [...new Map([...underCovers, ...loneVariants].map((v) => [v.id, v])).values()];
  const missing = coverIds.filter((id) => !covers.some((c) => c.id === id));
  console.log(`hide: ${covers.length} covers, ${variants.length} variant images (${underCovers.length} under those covers)${missing.length ? `, ${missing.length} cover ids not found (already hidden?)` : ""}`);
  for (const c of covers) console.log(`  cover ${c.id} gcd ${c.gcd_issue_id ?? "-"} ${c.series_title} #${c.issue_number} ${c.storage_path ?? "(no file)"}`);
  for (const v of loneVariants) console.log(`  variant ${v.id} gcd ${v.gcd_issue_id ?? "-"} ${v.storage_path ?? "(no file)"}`);
  if (!APPLY) return console.log("dry run: nothing changed (add --apply)");

  await ensurePrivateBucket();
  const hiddenBy = String(args.by ?? "hideCovers.js");
  const reason = String(args.reason ?? "nudity");
  for (const v of variants) {
    const parentHidden = covers.some((c) => c.id === v.canonical_cover_id) && !variantIds.includes(v.id);
    await must(sb.from("hidden_covers").upsert(hiddenRecord("variant", v, { reason: parentHidden ? `${reason} (cover hidden)` : reason, hiddenBy }), { onConflict: "kind,row_id" }), "archive variant");
    await must(sb.from("cover_variants").delete().eq("id", v.id), "delete variant");
    const files = await stashFiles(v.storage_path);
    console.log(`  hid variant ${v.id} files ${files.original}/${files.thumb}`);
  }
  for (const c of covers) {
    await must(sb.from("hidden_covers").upsert(hiddenRecord("cover", c, { reason, hiddenBy }), { onConflict: "kind,row_id" }), "archive cover");
    await must(sb.from("canonical_covers").delete().eq("id", c.id), "delete cover");
    const files = await stashFiles(c.storage_path);
    console.log(`  hid cover ${c.id} files ${files.original}/${files.thumb}`);
  }
  const refs = await clearReferences(
    [...covers, ...variants].map((r) => r.storage_path),
    [...covers, ...variants].map((r) => r.gcd_issue_id),
  );
  console.log(`done: listings blanked ${refs.listings}, featured covers cleared ${refs.featured}, copy covers cleared ${refs.copyCovers}, card cache keys dropped ${refs.cacheKeys}`);
}

async function unhide(ids, all) {
  let rows;
  if (all) rows = await must(sb.from("hidden_covers").select("*").order("hidden_at"), "hidden lookup");
  else {
    const byId = await must(sb.from("hidden_covers").select("*").in("id", ids), "hidden lookup");
    const byRow = await must(sb.from("hidden_covers").select("*").in("row_id", ids), "hidden lookup");
    rows = [...new Map([...byId, ...byRow].map((r) => [r.id, r])).values()];
    // A cover comes back with the variant images that were hidden only because of it.
    const coverRowIds = rows.filter((r) => r.kind === "cover").map((r) => r.row_id);
    if (coverRowIds.length) {
      const kids = await must(sb.from("hidden_covers").select("*").eq("kind", "variant").like("reason", "%(cover hidden)"), "variant lookup");
      for (const k of kids) if (coverRowIds.includes(k.row_data?.canonical_cover_id)) rows.push(k);
      rows = [...new Map(rows.map((r) => [r.id, r])).values()];
    }
  }
  const covers = rows.filter((r) => r.kind === "cover");
  const variants = rows.filter((r) => r.kind === "variant");
  console.log(`unhide: ${covers.length} covers, ${variants.length} variant images`);
  for (const r of rows) console.log(`  ${r.kind} ${r.row_id} gcd ${r.gcd_issue_id ?? "-"} ${r.storage_path ?? "(no file)"} (${r.reason})`);
  if (!APPLY) return console.log("dry run: nothing changed (add --apply)");
  // Covers first: variants point at them.
  for (const r of [...covers, ...variants]) {
    const files = await restoreFiles(r.storage_path);
    // Delete the archive row first, or the 0131 trigger skips the insert.
    await must(sb.from("hidden_covers").delete().eq("id", r.id), "drop archive row");
    const table = r.kind === "cover" ? "canonical_covers" : "cover_variants";
    const { error } = await sb.from(table).insert(r.row_data);
    if (error) {
      await must(sb.from("hidden_covers").insert(r), "re-archive after failed restore");
      throw new Error(`restore ${r.kind} ${r.row_id}: ${error.message}`);
    }
    console.log(`  restored ${r.kind} ${r.row_id} files ${files.original}/${files.thumb}`);
  }
  const keys = cacheKeysFor(rows.map((r) => r.gcd_issue_id));
  if (keys.length) await must(sb.from("library_item_cache").delete().in("cache_key", keys), "card cache delete");
  console.log("done");
}

async function main() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Supabase env missing");
  if (args.list) {
    const rows = await must(sb.from("hidden_covers").select("id, kind, row_id, gcd_issue_id, issue_number, storage_path, reason, hidden_at").order("hidden_at"), "list");
    for (const r of rows) console.log(`${r.hidden_at.slice(0, 10)} ${r.kind} ${r.id} gcd ${r.gcd_issue_id ?? "-"} ${r.storage_path ?? ""} (${r.reason})`);
    return console.log(`${rows.length} hidden`);
  }
  if (args.unhide) return unhide(list(args.ids), Boolean(args.all));
  if (args.reclear) {
    // Clears listing, featured, "Pick your cover" and card-cache references to every
    // hidden image again (a hide that stopped partway never reached this step).
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const page = await must(sb.from("hidden_covers").select("storage_path, gcd_issue_id").range(from, from + 999), "hidden lookup");
      rows.push(...page);
      if (page.length < 1000) break;
    }
    if (!APPLY) return console.log(`reclear: ${rows.length} hidden images; dry run (add --apply)`);
    const refs = await clearReferences(rows.map((r) => r.storage_path), rows.map((r) => r.gcd_issue_id));
    return console.log(`reclear done: listings blanked ${refs.listings}, featured covers cleared ${refs.featured}, copy covers cleared ${refs.copyCovers}, card cache keys dropped ${refs.cacheKeys}`);
  }
  let covers = list(args.covers);
  let variants = list(args.variants);
  if (args.from) {
    const results = JSON.parse(fs.readFileSync(String(args.from), "utf8"));
    const picked = idsToHide(Array.isArray(results) ? results : results.results, list(args.verdicts).length ? list(args.verdicts) : ["nudity"]);
    covers = [...covers, ...picked.covers];
    variants = [...variants, ...picked.variants];
  }
  if (!covers.length && !variants.length) throw new Error("nothing to do: pass --covers=, --variants=, --from= or --unhide");
  return hide(covers, variants);
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
