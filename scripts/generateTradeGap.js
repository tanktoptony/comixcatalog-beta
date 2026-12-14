// Writes gap-trades.json for the cover-ingest "trade" lane: pinned trade,
// hardcover and graphic-novel runs with no cover yet, pinned by
// scripts/matchTradeVolumes.js (trade-volume-pins.json). Rules live in
// scripts/lib/tradeGap.js. Reads only; no ComicVine calls.
//
//   node scripts/generateTradeGap.js [--out=gap-trades.json]

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { buildTradeGap } from "./lib/tradeGap.js";
import { withRetry } from "./lib/withRetry.js";

const PAGE_SIZE = 1000;
const IN_SIZE = 300;
const ROOT = path.resolve(import.meta.dirname, "..");

function option(name, fallback) {
  const value = process.argv.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
  return value == null ? fallback : value;
}

async function paged(label, build) {
  const all = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const rows = await withRetry(`${label} page ${from / PAGE_SIZE + 1}`, () => build().range(from, from + PAGE_SIZE - 1));
    all.push(...(rows ?? []));
    if (!rows || rows.length < PAGE_SIZE) break;
  }
  return all;
}

async function byIds(label, ids, build) {
  const unique = [...new Set(ids)];
  const all = [];
  for (let index = 0; index < unique.length; index += IN_SIZE) {
    const batch = unique.slice(index, index + IN_SIZE);
    for (let from = 0; ; from += PAGE_SIZE) {
      const rows = await withRetry(`${label} through ${batch.at(-1)}, page ${from / PAGE_SIZE + 1}`, () =>
        build(batch).range(from, from + PAGE_SIZE - 1));
      all.push(...(rows ?? []));
      if (!rows || rows.length < PAGE_SIZE) break;
    }
  }
  return all;
}

async function main() {
  dotenv.config({ path: path.join(ROOT, ".env.local"), quiet: true });
  const outPath = path.resolve(ROOT, option("--out", "gap-trades.json"));
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  }
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Every pinned series (US or not) so a volume shared with a foreign
  // edition still counts as shared.
  const series = await paged("pinned series", () => supabase
    .from("series")
    .select("gcd_id,title,year_start_cached,resolved_publisher_cached,comicvine_volume_id,us_market")
    .not("comicvine_volume_id", "is", null)
    .not("gcd_id", "is", null)
    .order("id", { ascending: true }));
  const usIds = series.filter((row) => row.us_market === true).map((row) => Number(row.gcd_id));

  const formats = await byIds("formats", usIds, (batch) => supabase
    .from("gcd_series")
    .select("gcd_id,publishing_format,binding")
    .in("gcd_id", batch)
    .order("gcd_id", { ascending: true }));
  const formatted = formats.filter((row) => row.publishing_format || row.binding).map((row) => Number(row.gcd_id));

  const covers = await byIds("covers", formatted, (batch) => supabase
    .from("canonical_covers")
    .select("series_gcd_id")
    .in("series_gcd_id", batch)
    .order("id", { ascending: true }));
  const coveredSeriesIds = new Set(covers.map((row) => Number(row.series_gcd_id)));

  const links = await byIds("edition links", formatted, (batch) => supabase
    .from("series_editions")
    .select("edition_gcd_id,work_gcd_id")
    .eq("role", "collected")
    .in("edition_gcd_id", batch)
    .order("edition_gcd_id", { ascending: true }));
  const works = await byIds("works", links.map((row) => Number(row.work_gcd_id)), (batch) => supabase
    .from("series")
    .select("gcd_id,reprint_count")
    .in("gcd_id", batch)
    .order("gcd_id", { ascending: true }));
  const reprints = new Map(works.map((row) => [Number(row.gcd_id), Number(row.reprint_count ?? 0)]));
  const priorityBySeries = new Map(links.map((row) => [Number(row.edition_gcd_id), reprints.get(Number(row.work_gcd_id)) ?? 0]));

  const uncovered = formatted.filter((id) => !coveredSeriesIds.has(id));
  const issues = await byIds("issues", uncovered, (batch) => supabase
    .from("gcd_issues")
    .select("gcd_id,series_gcd_id")
    .in("series_gcd_id", batch)
    .order("gcd_id", { ascending: true }));
  const seriesByIssue = new Map(issues.map((row) => [Number(row.gcd_id), Number(row.series_gcd_id)]));
  const owned = await byIds("member copies", [...seriesByIssue.keys()], (batch) => supabase
    .from("user_collections")
    .select("gcd_issue_id")
    .in("gcd_issue_id", batch)
    .order("id", { ascending: true }));
  const ownedSeriesIds = new Set(owned.map((row) => seriesByIssue.get(Number(row.gcd_issue_id))).filter(Boolean));

  const pinsPath = path.join(ROOT, "trade-volume-pins.json");
  const trustedVolumeIds = new Set(existsSync(pinsPath) ? JSON.parse(readFileSync(pinsPath, "utf8")).map(Number) : []);
  const targets = buildTradeGap({ series, formats, coveredSeriesIds, trustedVolumeIds, ownedSeriesIds, priorityBySeries });
  writeFileSync(outPath, `${JSON.stringify(targets, null, 2)}\n`);
  console.log(`Pinned series: ${series.length}; US with a format: ${formatted.length}; covered: ${coveredSeriesIds.size}`);
  console.log(`Trade targets: ${targets.length} (${targets.filter((row) => ownedSeriesIds.has(row.series_gcd_id)).length} with a member copy) -> ${path.relative(ROOT, outPath)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
