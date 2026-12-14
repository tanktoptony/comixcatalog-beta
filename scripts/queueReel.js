// Queue a local MP4 for Instagram Reels.
//
//   node scripts/queueReel.js clip.mp4 --key episode-12 --caption-file caption.txt
//   node scripts/queueReel.js clip.mp4 --key episode-12 --caption-file caption.txt --cover cover.jpg --apply
//
// --cover is a 9:16 JPEG for the Reel's tile. Without one Instagram shows the
// first frame, which on our Shorts is usually the empty background.
//
// The default is a local dry run. --apply uploads the video to the public
// social-video bucket and writes scripts/igReels/queue.json.

import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "..", ".env.local"), quiet: true });

export const QUEUE_PATH = path.join(__dirname, "igReels", "queue.json");
export const NEXT_CONFIG_PATH = path.resolve(__dirname, "..", "next.config.mjs");
export const BUCKET = "social-video";
export const MAX_DURATION_SECONDS = 90;
// Supabase rejects uploads over 50 MB on this project ("The object exceeded the
// maximum allowed size"). Re-encode bigger Shorts (about 4 Mbps) before queueing.
export const MAX_BYTES = 50 * 1024 * 1024;
export const COVER_BUCKET = "comic-covers";
export const MAX_COVER_BYTES = 8 * 1024 * 1024;

export function validateCover(filePath) {
  if (!/\.jpe?g$/i.test(filePath)) throw new Error("--cover must be a JPEG.");
  const stat = fs.statSync(filePath);
  if (stat.size >= MAX_COVER_BYTES) throw new Error("--cover must be under 8 MB.");
  return { bytes: stat.size };
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index < 0 ? null : args[index + 1] ?? null;
}

// /ig/<post> tags a visit utm_source=instagram, utm_campaign=vs-<post>, so a
// signup from a Reel is credited to Instagram and to that Reel. (/yt would
// credit YouTube.) Instagram captions aren't clickable, so the link is typed text.
export function hasIgRedirect(configText) {
  return /source:\s*["']\/ig\/:post/.test(String(configText));
}

export function reelLink(key) {
  const slug = String(key).toLowerCase();
  return /^[a-z0-9-]{2,40}$/.test(slug) ? `comixcatalog.com/ig/${slug}` : null;
}

export function enforceCaption(caption, key, { igRedirect = true } = {}) {
  const body = String(caption ?? "").trim();
  if (!body) throw new Error("Caption is empty.");
  const hashtags = body.match(/#[a-z0-9_]+/gi) ?? [];
  if (hashtags.length > 5) throw new Error("Caption may contain at most 5 hashtags.");
  const link = igRedirect ? reelLink(key) : null;
  const linkOrBio = link ? `Link in bio, or type ${link}` : "Link in bio.";
  return `${body}\n\n${linkOrBio}\nFull episode on YouTube: @comixcatalog`;
}

function ffprobe(filePath) {
  try {
    const output = execFileSync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=format_name,duration:stream=codec_type,codec_name,width,height",
      "-of", "json", filePath,
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { available: true, data: JSON.parse(output) };
  } catch (error) {
    if (error?.code === "ENOENT") return { available: false, data: null };
    throw new Error(`ffprobe could not inspect the video: ${error.message}`);
  }
}

export function validateVideo(filePath, { probe = ffprobe } = {}) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext !== ".mp4") throw new Error("Reels must be an MP4 file.");
  const stat = fs.statSync(filePath);
  if (stat.size >= MAX_BYTES) throw new Error("Reels must be under 50 MB (the storage upload limit). Re-encode at about 4 Mbps.");

  const result = probe(filePath);
  if (!result.available) {
    console.warn("Warning: ffprobe is not installed. Skipping duration and aspect-ratio checks.");
    return { bytes: stat.size, probed: false };
  }
  const video = (result.data.streams ?? []).find((stream) => stream.codec_type === "video");
  const duration = Number(result.data.format?.duration);
  const ratio = Number(video?.width) / Number(video?.height);
  if (!video || !Number.isFinite(ratio)) throw new Error("Could not find a video stream.");
  if (Math.abs(ratio - (9 / 16)) > 0.01) throw new Error("Reels must be 9:16 vertical video.");
  if (!Number.isFinite(duration) || duration >= MAX_DURATION_SECONDS) throw new Error("Reels must be under 90 seconds.");
  if (!/\bmp4\b/i.test(String(result.data.format?.format_name ?? ""))) {
    throw new Error("The file does not have an MP4 container.");
  }
  return { bytes: stat.size, probed: true, duration, width: video.width, height: video.height };
}

function readQueue(queuePath = QUEUE_PATH) {
  if (!fs.existsSync(queuePath)) return { reels: [] };
  const parsed = JSON.parse(fs.readFileSync(queuePath, "utf8"));
  return Array.isArray(parsed) ? { reels: parsed } : { reels: parsed.reels ?? [] };
}

export function queueEntry(queue, entry) {
  const reels = Array.isArray(queue) ? queue : (queue?.reels ?? []);
  if (reels.some((item) => item.key === entry.key && !item.posted_at)) {
    throw new Error(`An unposted Reel with key "${entry.key}" is already queued.`);
  }
  return { reels: [...reels, entry] };
}

function writeQueue(queuePath, queue) {
  fs.mkdirSync(path.dirname(queuePath), { recursive: true });
  fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2) + "\n");
}

async function createSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for --apply.");
  return createClient(url, key);
}

async function ensureBucket(supabase) {
  const { error } = await supabase.storage.createBucket(BUCKET, {
    public: true,
    fileSizeLimit: `${MAX_BYTES}B`,
    allowedMimeTypes: ["video/mp4"],
  });
  if (error && !/already exists|duplicate/i.test(error.message ?? "")) throw error;
}

export async function run({
  args = process.argv.slice(2),
  queuePath = QUEUE_PATH,
  nextConfigPath = NEXT_CONFIG_PATH,
  supabaseFactory = createSupabase,
  now = new Date(),
  validate = validateVideo,
} = {}) {
  const filePath = args.find((arg) => !arg.startsWith("--"));
  const key = argValue(args, "--key");
  const captionFile = argValue(args, "--caption-file");
  const notBefore = argValue(args, "--not-before");
  const coverFile = argValue(args, "--cover");
  const apply = args.includes("--apply");
  if (!filePath || !key || !captionFile) {
    throw new Error("Usage: node scripts/queueReel.js <mp4> --key <key> --caption-file <txt> [--cover <jpg>] [--not-before <iso>] [--apply]");
  }
  if (!/^[a-z0-9][a-z0-9-]{1,79}$/i.test(key)) throw new Error("--key must be 2 to 80 letters, numbers or hyphens.");
  if (notBefore && Number.isNaN(Date.parse(notBefore))) throw new Error("--not-before must be a valid ISO date.");

  const resolvedFile = path.resolve(filePath);
  const captionPath = path.resolve(captionFile);
  validate(resolvedFile);
  const resolvedCover = coverFile ? path.resolve(coverFile) : null;
  if (resolvedCover) validateCover(resolvedCover);
  const configText = fs.readFileSync(nextConfigPath, "utf8");
  const caption = enforceCaption(fs.readFileSync(captionPath, "utf8"), key, { igRedirect: hasIgRedirect(configText) });
  const queue = readQueue(queuePath);
  const storagePath = `reels/${key}.mp4`;
  const coverPath = resolvedCover ? `brand/reel-covers/${key}.jpg` : null;
  const entry = { key, video_path: storagePath, ...(coverPath ? { cover_path: coverPath } : {}), caption, ...(notBefore ? { not_before: notBefore } : { not_before: now.toISOString() }) };
  const nextQueue = queueEntry(queue, entry);

  if (!apply) {
    console.log(`[dry-run] Would upload ${resolvedFile} to ${BUCKET}/${storagePath} and append it to ${queuePath}.`);
    if (coverPath) console.log(`[dry-run] Would upload ${resolvedCover} to ${COVER_BUCKET}/${coverPath}.`);
    else console.warn("Warning: no --cover. Instagram will use the first frame as the Reel's tile.");
    console.log(`Caption:\n${caption}`);
    return { applied: false, entry };
  }

  const supabase = await supabaseFactory();
  await ensureBucket(supabase);
  const bytes = fs.readFileSync(resolvedFile);
  const { error } = await supabase.storage.from(BUCKET).upload(storagePath, bytes, {
    contentType: "video/mp4",
    cacheControl: "31536000",
    upsert: true,
  });
  if (error) throw error;
  if (coverPath) {
    const { error: coverError } = await supabase.storage.from(COVER_BUCKET).upload(coverPath, fs.readFileSync(resolvedCover), {
      contentType: "image/jpeg",
      cacheControl: "31536000",
      upsert: true,
    });
    if (coverError) throw coverError;
  }
  writeQueue(queuePath, nextQueue);
  console.log(`Queued ${key} at ${BUCKET}/${storagePath}.`);
  return { applied: true, entry };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
