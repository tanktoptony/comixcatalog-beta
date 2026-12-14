// Post the oldest due, unposted entry from scripts/igReels/queue.json.
// Dry run is the default. Use --apply or IG_REELS_LIVE=true for a real post.

import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  appendLedger,
  alreadyPostedToday,
  recordPostedToday,
} from "./instagramBot.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "..", ".env.local"), quiet: true });

export const QUEUE_PATH = path.join(__dirname, "igReels", "queue.json");
export const BUCKET = "social-video";
export const GRAPH = "https://graph.facebook.com/v21.0";
export const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export function queueEntries(queue) {
  return Array.isArray(queue) ? queue : (queue?.reels ?? []);
}

export function selectDueReel(queue, now = new Date()) {
  const nowMs = new Date(now).getTime();
  return queueEntries(queue)
    .filter((entry) => !entry.posted_at && !entry.media_id && entry.video_path && Number.isFinite(Date.parse(entry.not_before)) && Date.parse(entry.not_before) <= nowMs)
    .sort((a, b) => Date.parse(a.not_before) - Date.parse(b.not_before))[0] ?? null;
}

export function publicVideoUrl(supabaseUrl, storagePath) {
  return `${String(supabaseUrl).replace(/\/+$/, "")}/storage/v1/object/public/${BUCKET}/${String(storagePath).split("/").map(encodeURIComponent).join("/")}`;
}

// Without a cover, Instagram shows the Reel's first frame, and most of our
// Shorts open on the empty background before anything fades in (Dec 2026:
// both Witchblade Reels showed a blank blue or black tile). social-video only
// accepts MP4, so covers are JPEGs in the public comic-covers bucket, next to
// the bot's brand cards, at brand/reel-covers/<key>.jpg.
export const COVER_BUCKET = "comic-covers";
export function publicCoverUrl(supabaseUrl, coverPath) {
  if (!coverPath) return null;
  return `${String(supabaseUrl).replace(/\/+$/, "")}/storage/v1/object/public/${COVER_BUCKET}/${String(coverPath).split("/").map(encodeURIComponent).join("/")}`;
}

async function readJson(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { throw new Error(`Instagram returned non-JSON (${response.status}): ${text.slice(0, 300)}`); }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForReelReady(containerId, token, {
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  intervalMs = 5000,
  sleep = defaultSleep,
  now = Date.now,
} = {}) {
  const started = now();
  let lastStatus = "UNKNOWN";
  for (;;) {
    const response = await fetchImpl(`${GRAPH}/${containerId}?${new URLSearchParams({ fields: "status_code", access_token: token })}`);
    const json = await readJson(response);
    if (!response.ok) throw new Error(`Reel status check failed: ${JSON.stringify(json)}`);
    lastStatus = json.status_code;
    if (lastStatus === "FINISHED") return json;
    if (lastStatus === "ERROR" || lastStatus === "EXPIRED") throw new Error(`Reel container failed: ${JSON.stringify(json)}`);
    if (now() - started >= timeoutMs) throw new Error(`Reel container timed out after ${Math.round(timeoutMs / 1000)} seconds (last status_code=${lastStatus}).`);
    await sleep(intervalMs);
  }
}

export async function publishReel(igUserId, containerId, token, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`${GRAPH}/${igUserId}/media_publish?${new URLSearchParams({ creation_id: containerId, access_token: token })}`, { method: "POST" });
  const json = await readJson(response);
  if (!response.ok || !json.id) throw new Error(`Reel publish failed: ${JSON.stringify(json)}`);
  return json.id;
}

// Every Reel caption carries comixcatalog.com/ig/<key>. On 2026-12-10 a run
// posted ep010-then but lost the race to commit the queue, so a late
// scheduled run posted it again four hours later. Before posting, look for
// the key on the account's recent media; the account itself is the record
// that cannot be lost.
export function captionHasKey(caption, key) {
  const escaped = String(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`/ig/${escaped}(?![\\w-])`).test(String(caption ?? ""));
}

export async function findPostedReel(igUserId, token, key, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`${GRAPH}/${igUserId}/media?${new URLSearchParams({ fields: "id,caption,timestamp", limit: "25", access_token: token })}`);
  const json = await readJson(response);
  if (!response.ok || !Array.isArray(json.data)) throw new Error(`Could not check recent Instagram posts before posting: ${JSON.stringify(json)}`);
  return json.data.find((media) => captionHasKey(media.caption, key)) ?? null;
}

function readQueue(queuePath) {
  const parsed = JSON.parse(fs.readFileSync(queuePath, "utf8"));
  return { parsed, reels: queueEntries(parsed) };
}

function writeQueue(queuePath, parsed, reels) {
  const next = Array.isArray(parsed) ? reels : { ...parsed, reels };
  fs.writeFileSync(queuePath, JSON.stringify(next, null, 2) + "\n");
}

export async function run({
  queuePath = QUEUE_PATH,
  now = new Date(),
  apply = process.argv.includes("--apply") || process.env.IG_REELS_LIVE === "true",
  fetchImpl = fetch,
  readyOptions = {},
  ledgerWriter = (key) => appendLedger(key),
  dateWriter = () => recordPostedToday(),
  postedToday = () => alreadyPostedToday(),
} = {}) {
  const { parsed, reels } = readQueue(queuePath);
  const entry = selectDueReel({ reels }, now);
  if (!entry) {
    console.log("No due Instagram Reel is queued.");
    return { applied: false, entry: null };
  }
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl) throw new Error("NEXT_PUBLIC_SUPABASE_URL is required to build the Reel URL.");
  const videoUrl = publicVideoUrl(supabaseUrl, entry.video_path);
  console.log(`Due Reel: ${entry.key}`);
  const coverUrl = publicCoverUrl(supabaseUrl, entry.cover_path);
  console.log(`Video: ${videoUrl}`);
  console.log(`Cover: ${coverUrl ?? "none (Instagram will use the first frame)"}`);
  console.log(`Caption:\n${entry.caption}`);
  if (!apply) {
    console.log("[dry-run] Not calling Instagram, Supabase, or writing the queue.");
    return { applied: false, entry, videoUrl, coverUrl };
  }
  if (postedToday()) {
    console.log("Already posted to Instagram today. Skipping this Reel so the daily guard remains one post.");
    return { applied: false, entry, videoUrl, skipped: "already-posted-today" };
  }

  const igUserId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const token = process.env.INSTAGRAM_ACCESS_TOKEN;
  if (!igUserId || !token) throw new Error("INSTAGRAM_BUSINESS_ACCOUNT_ID and INSTAGRAM_ACCESS_TOKEN are required for a live Reel post.");
  const existing = await findPostedReel(igUserId, token, entry.key, { fetchImpl });
  if (existing) {
    const index = reels.findIndex((item) => item.key === entry.key);
    const postedAt = existing.timestamp ? new Date(existing.timestamp).toISOString() : new Date().toISOString();
    reels[index] = { ...entry, posted_at: postedAt, media_id: existing.id };
    writeQueue(queuePath, parsed, reels);
    ledgerWriter(`reel:${entry.key}`);
    console.log(`Reel ${entry.key} is already on Instagram (${existing.id}). Recorded it instead of posting again.`);
    return { applied: false, entry: reels[index], mediaId: existing.id, skipped: "already-on-instagram" };
  }
  const createResponse = await fetchImpl(`${GRAPH}/${igUserId}/media`, {
    method: "POST",
    body: new URLSearchParams({
      media_type: "REELS",
      video_url: videoUrl,
      caption: entry.caption,
      share_to_feed: "true",
      ...(coverUrl ? { cover_url: coverUrl } : entry.cover_offset_ms != null ? { thumb_offset: String(entry.cover_offset_ms) } : {}),
      access_token: token,
    }),
  });
  const created = await readJson(createResponse);
  if (!createResponse.ok || !created.id) throw new Error(`Reel container creation failed: ${JSON.stringify(created)}`);
  await waitForReelReady(created.id, token, { fetchImpl, ...readyOptions });
  const mediaId = await publishReel(igUserId, created.id, token, { fetchImpl });
  const postedAt = new Date().toISOString();
  const index = reels.findIndex((item) => item.key === entry.key);
  reels[index] = { ...entry, posted_at: postedAt, media_id: mediaId };
  writeQueue(queuePath, parsed, reels);
  ledgerWriter(`reel:${entry.key}`);
  dateWriter();
  console.log(`Posted Reel ${entry.key}: ${mediaId}`);
  return { applied: true, entry: reels[index], mediaId };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
