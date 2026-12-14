import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.NEXT_PUBLIC_SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test-key";
const { selectDueReel, waitForReelReady, run, captionHasKey } = await import("./igReelPost.js");

function tempQueue(reels) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comixcatalog-ig-reel-test-"));
  const file = path.join(dir, "queue.json");
  fs.writeFileSync(file, JSON.stringify({ reels }, null, 2));
  return file;
}

test("selectDueReel picks the oldest due unposted entry", () => {
  const now = new Date("2026-12-05T16:00:00Z");
  const queue = { reels: [
    { key: "future", video_path: "reels/future.mp4", not_before: "2026-12-06T00:00:00Z" },
    { key: "newer", video_path: "reels/newer.mp4", not_before: "2026-12-05T15:00:00Z" },
    { key: "oldest", video_path: "reels/oldest.mp4", not_before: "2026-12-05T10:00:00Z" },
    { key: "posted", video_path: "reels/posted.mp4", not_before: "2026-12-05T09:00:00Z", posted_at: now.toISOString() },
  ] };
  assert.equal(selectDueReel(queue, now).key, "oldest");
});

test("status polling fails loudly at its timeout", async () => {
  let tick = 0;
  await assert.rejects(
    waitForReelReady("container", "token", {
      fetchImpl: async () => new Response(JSON.stringify({ status_code: "IN_PROGRESS" }), { status: 200 }),
      timeoutMs: 10,
      intervalMs: 0,
      sleep: async () => { tick += 1; },
      now: () => (tick > 0 ? 11 : 0),
    }),
    /timed out/,
  );
});

test("dry run makes no network calls", async () => {
  const queue = tempQueue([{ key: "episode-12", video_path: "reels/episode-12.mp4", caption: "Watch\nFull episode on YouTube: @comixcatalog", not_before: "2026-12-05T10:00:00Z" }]);
  let calls = 0;
  const result = await run({ queuePath: queue, now: new Date("2026-12-05T16:00:00Z"), apply: false, fetchImpl: async () => { calls += 1; throw new Error("network"); } });
  assert.equal(result.applied, false);
  assert.equal(calls, 0);
});

test("a live publish writes the queue entry and shared Instagram ledger", async () => {
  const queue = tempQueue([{ key: "episode-12", video_path: "reels/episode-12.mp4", caption: "Watch\nFull episode on YouTube: @comixcatalog", not_before: "2026-12-05T10:00:00Z" }]);
  process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = "ig-user";
  process.env.INSTAGRAM_ACCESS_TOKEN = "ig-token";
  const calls = [];
  const ledger = [];
  let dateWrites = 0;
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.includes("/ig-user/media?")) return new Response(JSON.stringify({ data: [{ id: "old", caption: "Link in bio, or type comixcatalog.com/ig/episode-1", timestamp: "2026-12-01T00:00:00+0000" }] }), { status: 200 });
    if (url.includes("media_publish")) return new Response(JSON.stringify({ id: "media-1" }), { status: 200 });
    if (url.includes("container-1?")) return new Response(JSON.stringify({ status_code: "FINISHED" }), { status: 200 });
    return new Response(JSON.stringify({ id: "container-1" }), { status: 200 });
  };
  const result = await run({ queuePath: queue, now: new Date("2026-12-05T16:00:00Z"), apply: true, fetchImpl, postedToday: () => false, ledgerWriter: (key) => ledger.push(key), dateWriter: () => { dateWrites += 1; }, readyOptions: { intervalMs: 0 } });
  assert.equal(result.mediaId, "media-1");
  assert.deepEqual(ledger, ["reel:episode-12"]);
  assert.equal(dateWrites, 1);
  assert.equal(JSON.parse(fs.readFileSync(queue, "utf8")).reels[0].posted_at != null, true);
  assert.equal(calls.length, 4);
});

test("captionHasKey matches the whole key only", () => {
  assert.equal(captionHasKey("Link in bio, or type comixcatalog.com/ig/ep010-then\nFull episode", "ep010-then"), true);
  assert.equal(captionHasKey("comixcatalog.com/ig/ep010-then-more", "ep010-then"), false);
  assert.equal(captionHasKey("comixcatalog.com/ig/ep010-the", "ep010-then"), false);
  assert.equal(captionHasKey(null, "ep010-then"), false);
});

test("a Reel already on Instagram is recorded, not posted again", async () => {
  const queue = tempQueue([{ key: "ep010-then", video_path: "reels/ep010-then.mp4", caption: "Witchblade\nLink in bio, or type comixcatalog.com/ig/ep010-then", not_before: "2026-12-09T12:00:00Z" }]);
  process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = "ig-user";
  process.env.INSTAGRAM_ACCESS_TOKEN = "ig-token";
  const calls = [];
  const ledger = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.includes("/ig-user/media?")) return new Response(JSON.stringify({ data: [{ id: "18135105062506979", caption: "Witchblade\nLink in bio, or type comixcatalog.com/ig/ep010-then", timestamp: "2026-12-10T02:12:21+0000" }] }), { status: 200 });
    throw new Error(`unexpected call ${url}`);
  };
  const result = await run({ queuePath: queue, now: new Date("2026-12-10T06:07:00Z"), apply: true, fetchImpl, postedToday: () => false, ledgerWriter: (key) => ledger.push(key), dateWriter: () => {} });
  assert.equal(result.skipped, "already-on-instagram");
  assert.equal(calls.length, 1);
  assert.deepEqual(ledger, ["reel:ep010-then"]);
  const saved = JSON.parse(fs.readFileSync(queue, "utf8")).reels[0];
  assert.equal(saved.media_id, "18135105062506979");
  assert.equal(saved.posted_at, "2026-12-10T02:12:21.000Z");
});

test("a failed check of recent posts stops the run before posting", async () => {
  const queue = tempQueue([{ key: "ep010-tnt", video_path: "reels/ep010-tnt.mp4", caption: "comixcatalog.com/ig/ep010-tnt", not_before: "2026-12-09T12:00:00Z" }]);
  process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = "ig-user";
  process.env.INSTAGRAM_ACCESS_TOKEN = "ig-token";
  let posts = 0;
  const fetchImpl = async (url, options) => {
    if (options?.method === "POST") posts += 1;
    return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 400 });
  };
  await assert.rejects(run({ queuePath: queue, now: new Date("2026-12-12T16:00:00Z"), apply: true, fetchImpl, postedToday: () => false, ledgerWriter: () => {}, dateWriter: () => {} }), /Could not check recent Instagram posts/);
  assert.equal(posts, 0);
});

test("a queued cover is sent as cover_url so the tile is not the blank first frame", async () => {
  const queue = tempQueue([{ key: "ep010-tnt", video_path: "reels/ep010-tnt.mp4", cover_path: "brand/reel-covers/ep010-tnt.jpg", caption: "Watch\nFull episode on YouTube: @comixcatalog", not_before: "2026-12-05T10:00:00Z", cover_offset_ms: 4000 }]);
  process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = "ig-user";
  process.env.INSTAGRAM_ACCESS_TOKEN = "ig-token";
  let created = null;
  const fetchImpl = async (url, options) => {
    if (url.includes("/ig-user/media?")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes("media_publish")) return new Response(JSON.stringify({ id: "media-2" }), { status: 200 });
    if (url.includes("container-2?")) return new Response(JSON.stringify({ status_code: "FINISHED" }), { status: 200 });
    created = new URLSearchParams(options.body);
    return new Response(JSON.stringify({ id: "container-2" }), { status: 200 });
  };
  await run({ queuePath: queue, now: new Date("2026-12-05T16:00:00Z"), apply: true, fetchImpl, postedToday: () => false, ledgerWriter: () => {}, dateWriter: () => {}, readyOptions: { intervalMs: 0 } });
  assert.equal(created.get("cover_url"), `${process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, "")}/storage/v1/object/public/comic-covers/brand/reel-covers/ep010-tnt.jpg`);
  assert.equal(created.get("thumb_offset"), null);
});

test("dry run reports the cover URL, or none without one", async () => {
  const withCover = tempQueue([{ key: "a1", video_path: "reels/a1.mp4", cover_path: "brand/reel-covers/a1.jpg", caption: "x", not_before: "2026-12-05T10:00:00Z" }]);
  const r1 = await run({ queuePath: withCover, now: new Date("2026-12-05T16:00:00Z"), apply: false });
  assert.match(r1.coverUrl, /\/comic-covers\/brand\/reel-covers\/a1\.jpg$/);
  const without = tempQueue([{ key: "a2", video_path: "reels/a2.mp4", caption: "x", not_before: "2026-12-05T10:00:00Z" }]);
  const r2 = await run({ queuePath: without, now: new Date("2026-12-05T16:00:00Z"), apply: false });
  assert.equal(r2.coverUrl, null);
});
