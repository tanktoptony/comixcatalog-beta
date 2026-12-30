#!/usr/bin/env node
// Check covers for nudity (Tony, 2026-12-30: no nudity, keep it all ages).
//
//   node scripts/sweepCoverNudity.js --out=<results.json> [--count] [--limit=N]
//        [--publishers="Avatar Press,Zenescope Entertainment"] [--concurrency=4] [--batch]
//
// Collects the covers (and variant images) filed under the publishers in
// DEFAULT_SWEEP_PUBLISHERS, or --publishers, and asks Claude to classify each
// 400px thumb: nudity / implied / suggestive / none (see coverNuditySweep.js).
// It only reads and writes the results file; nothing is hidden. Re-running with
// the same --out skips covers already checked. Then:
//   node scripts/hideCovers.js --from=<results.json>            (dry run)
//   node scripts/hideCovers.js --from=<results.json> --apply    (hides "nudity" only)
// --count lists how many images it would check and stops, at no cost.
// --batch sends everything through the Message Batches API at half price
// (results within a day, usually an hour; the batch ids are saved in the
// results file, so re-running the same command picks them up). Batches can't
// use the refusal fallback, so a refusal comes back as "review". Images that
// error in a batch are retried by a later run without --batch.

import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SWEEP_MODEL, SWEEP_SYSTEM, SWEEP_PROMPT, SWEEP_SCHEMA, DEFAULT_SWEEP_PUBLISHERS,
  thumbUrl, originalUrl, parseVerdict, summarize, costDollars,
} from "./lib/coverNuditySweep.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
for (const file of [".env.local", "../.env.local"]) {
  const p = path.resolve(__dirname, "..", file);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
}

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const sb = createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const publishers = typeof args.publishers === "string" ? args.publishers.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_SWEEP_PUBLISHERS;
const LIMIT = args.limit ? Number(args.limit) : Infinity;
const CONCURRENCY = Math.max(1, Math.min(8, Number(args.concurrency ?? 4)));

async function pages(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

async function collect() {
  const covers = new Map();
  for (const name of publishers) {
    const { data: pubs, error } = await sb.from("gcd_publishers").select("gcd_id").ilike("name", `${name}%`);
    if (error) throw new Error(error.message);
    const seriesIds = [];
    for (const p of pubs ?? []) {
      const rows = await pages(() => sb.from("gcd_series").select("gcd_id").eq("publisher_gcd_id", p.gcd_id).order("gcd_id"));
      seriesIds.push(...rows.map((r) => r.gcd_id));
    }
    let n = 0;
    for (let i = 0; i < seriesIds.length; i += 200) {
      const part = seriesIds.slice(i, i + 200);
      const rows = await pages(() => sb.from("canonical_covers").select("id, gcd_issue_id, series_title, issue_number, storage_path").in("series_gcd_id", part).not("storage_path", "is", null).order("id"));
      for (const r of rows) { covers.set(r.id, r); n += 1; }
    }
    // Covers ComicVine filed under the publisher that have no GCD series yet.
    const byText = await pages(() => sb.from("canonical_covers").select("id, gcd_issue_id, series_title, issue_number, storage_path").ilike("publisher", `${name}%`).not("storage_path", "is", null).order("id"));
    for (const r of byText) { if (!covers.has(r.id)) n += 1; covers.set(r.id, r); }
    console.log(`${name}: ${pubs?.length ?? 0} publisher records, ${seriesIds.length} series, ${n} covers`);
  }
  const ids = [...covers.keys()];
  const variants = [];
  for (let i = 0; i < ids.length; i += 200) {
    const rows = await pages(() => sb.from("cover_variants").select("id, gcd_issue_id, canonical_cover_id, storage_path").in("canonical_cover_id", ids.slice(i, i + 200)).not("storage_path", "is", null).order("id"));
    variants.push(...rows);
  }
  return [
    ...[...covers.values()].map((c) => ({ kind: "cover", id: c.id, gcd_issue_id: c.gcd_issue_id, storage_path: c.storage_path, label: `${c.series_title} #${c.issue_number}` })),
    ...variants.map((v) => {
      const parent = covers.get(v.canonical_cover_id);
      return { kind: "variant", id: v.id, gcd_issue_id: v.gcd_issue_id ?? parent?.gcd_issue_id ?? null, storage_path: v.storage_path, label: `${parent?.series_title ?? "?"} #${parent?.issue_number ?? "?"} (variant image)` };
    }),
  ];
}

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const BATCH_PRICE = 0.5;

function requestParams(url) {
  return {
    model: SWEEP_MODEL, max_tokens: 2000,
    system: SWEEP_SYSTEM,
    messages: [{ role: "user", content: [{ type: "image", source: { type: "url", url } }, { type: "text", text: SWEEP_PROMPT }] }],
    output_config: { effort: "low", format: { type: "json_schema", schema: SWEEP_SCHEMA } },
  };
}

const customId = (item) => `${item.kind === "cover" ? "c" : "v"}_${item.id}`;

async function runBatches(todo, kept, state, save) {
  const byId = new Map(todo.map((item) => [customId(item), item]));
  state.batches = state.batches ?? [];
  const pending = state.batches.filter((b) => !b.collected);
  if (!pending.length && todo.length) {
    for (let i = 0; i < todo.length; i += 5000) {
      const part = todo.slice(i, i + 5000);
      const batch = await client.messages.batches.create({
        requests: part.map((item) => ({ custom_id: customId(item), params: requestParams(thumbUrl(SUPABASE_URL, item.storage_path)) })),
      });
      state.batches.push({ id: batch.id, size: part.length, collected: false });
      console.log(`created batch ${batch.id} (${part.length} images)`);
      save();
    }
  }
  for (const b of state.batches.filter((x) => !x.collected)) {
    for (;;) {
      const batch = await client.messages.batches.retrieve(b.id);
      if (batch.processing_status === "ended") break;
      const c = batch.request_counts;
      console.log(`  ${b.id}: ${c.processing} processing, ${c.succeeded} done, ${c.errored} errored`);
      await new Promise((resolve) => setTimeout(resolve, 60_000));
    }
    const done = new Set(kept.map((r) => customId(r)));
    for await (const result of await client.messages.batches.results(b.id)) {
      const item = byId.get(result.custom_id);
      if (!item || done.has(result.custom_id)) continue;
      if (result.result.type === "succeeded") {
        const message = result.result.message;
        for (const k of Object.keys(usage)) usage[k] += message.usage?.[k] ?? 0;
        const r = { ...item, ...parseVerdict(message), image: "thumb" };
        kept.push(r);
        if (r.verdict !== "none") console.log(`  ${r.verdict.padEnd(10)} ${r.label} (${r.kind} ${r.id}) ${r.reason}`);
      } else {
        // Errored or expired: left out so the next run (without --batch) retries it.
        console.log(`  ${result.result.type} ${item.label}: ${JSON.stringify(result.result.error ?? "").slice(0, 160)}`);
      }
    }
    b.collected = true;
    save();
  }
}

async function ask(url) {
  const response = await client.beta.messages.create({
    betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
    ...requestParams(url),
  });
  for (const k of Object.keys(usage)) usage[k] += response.usage?.[k] ?? 0;
  return parseVerdict(response);
}

async function classify(item) {
  try {
    return { ...item, ...(await ask(thumbUrl(SUPABASE_URL, item.storage_path))), image: "thumb" };
  } catch (error) {
    // A missing thumb makes the image fetch fail; try the original once.
    if (error instanceof Anthropic.BadRequestError) {
      try {
        return { ...item, ...(await ask(originalUrl(SUPABASE_URL, item.storage_path))), image: "original" };
      } catch (inner) {
        return { ...item, verdict: "error", reason: String(inner.message ?? inner).slice(0, 200) };
      }
    }
    return { ...item, verdict: "error", reason: String(error.message ?? error).slice(0, 200) };
  }
}

async function main() {
  if (!SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Supabase env missing");
  const items = await collect();
  console.log(`images to check: ${items.length} (${items.filter((i) => i.kind === "cover").length} covers, ${items.filter((i) => i.kind === "variant").length} variant images)`);
  if (args.count) return;
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY missing");
  if (typeof args.out !== "string") throw new Error("pass --out=<results.json>");

  const state = fs.existsSync(args.out) ? JSON.parse(fs.readFileSync(args.out, "utf8")) : {};
  const results = state.results ?? [];
  // Errors are retried on the next run; every other verdict is kept.
  const kept = results.filter((r) => r.verdict !== "error");
  const done = new Set(kept.map((r) => `${r.kind}:${r.id}`));
  const todo = items.filter((i) => !done.has(`${i.kind}:${i.id}`)).slice(0, LIMIT);
  console.log(`already checked ${done.size}, checking ${todo.length} now`);
  const save = () => fs.writeFileSync(args.out, JSON.stringify({ model: SWEEP_MODEL, publishers, updated_at: new Date().toISOString(), batches: state.batches ?? [], results: kept }, null, 1));

  if (args.batch) {
    await runBatches(todo, kept, state, save);
    save();
    console.log("verdicts (all runs):", summarize(kept));
    console.log(`this run: about ${(costDollars(usage) * BATCH_PRICE).toFixed(2)} at batch prices (${usage.input_tokens} in, ${usage.output_tokens} out)`);
    return;
  }

  let next = 0;
  let finished = 0;
  async function worker() {
    while (next < todo.length) {
      const item = todo[next++];
      const r = await classify(item);
      kept.push(r);
      finished += 1;
      if (r.verdict !== "none") console.log(`  ${r.verdict.padEnd(10)} ${r.label} (${r.kind} ${r.id}) ${r.reason}`);
      if (finished % 25 === 0) {
        save();
        console.log(`  ${finished}/${todo.length} checked, about $${costDollars(usage).toFixed(2)} so far`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  save();
  console.log("verdicts (all runs):", summarize(kept));
  console.log(`this run: ${finished} images, about $${costDollars(usage).toFixed(2)} (${usage.input_tokens} in, ${usage.output_tokens} out)`);
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
