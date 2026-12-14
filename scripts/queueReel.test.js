import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { enforceCaption, hasIgRedirect, run, validateVideo } = await import("./queueReel.js");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "comixcatalog-reel-test-"));
}

test("caption uses the /ig link (credited to Instagram) and ends with the YouTube line", () => {
  const caption = enforceCaption("A new short #comics", "ep012-clip", { igRedirect: true });
  assert.match(caption, /Link in bio, or type comixcatalog\.com\/ig\/ep012-clip\n/);
  assert.ok(caption.endsWith("Full episode on YouTube: @comixcatalog"));
  assert.throws(() => enforceCaption("#one #two #three #four #five #six", "episode-12"), /at most 5/);
});

test("caption falls back to link in bio without the /ig redirect or with a long key", () => {
  assert.equal(hasIgRedirect('redirects() { return [{ source: "/yt" }]; }'), false);
  assert.equal(hasIgRedirect('{ source: "/ig/:post([a-z0-9-]{2,40})" }'), true);
  assert.match(enforceCaption("Watch this", "episode-12", { igRedirect: false }), /Link in bio\./);
  assert.match(enforceCaption("Watch this", "x".repeat(41), { igRedirect: true }), /Link in bio\./);
});

test("video validation checks MP4, size, aspect ratio and duration", () => {
  const dir = tempDir();
  const file = path.join(dir, "clip.mp4");
  fs.writeFileSync(file, "x");
  const result = validateVideo(file, { probe: () => ({ available: true, data: { format: { format_name: "mov,mp4,m4a", duration: "12" }, streams: [{ codec_type: "video", width: 1080, height: 1920 }] } }) });
  assert.equal(result.probed, true);
  assert.throws(() => validateVideo(file, { probe: () => ({ available: true, data: { format: { format_name: "mp4", duration: "12" }, streams: [{ codec_type: "video", width: 1920, height: 1080 }] } }) }), /9:16/);
});

test("dry run validates and queues locally without creating a Supabase client", async () => {
  const dir = tempDir();
  const video = path.join(dir, "clip.mp4");
  const caption = path.join(dir, "caption.txt");
  const queue = path.join(dir, "queue.json");
  fs.writeFileSync(video, "not a real video");
  fs.writeFileSync(caption, "A short");
  let network = false;
  const result = await run({
    args: [video, "--key", "episode-12", "--caption-file", caption],
    queuePath: queue,
    validate: () => {},
    supabaseFactory: async () => { network = true; throw new Error("network"); },
  });
  assert.equal(result.applied, false);
  assert.equal(network, false);
  assert.equal(fs.existsSync(queue), false);
});

test("--cover records the cover path and rejects a non-JPEG", async () => {
  const dir = tempDir();
  const video = path.join(dir, "clip.mp4");
  const caption = path.join(dir, "caption.txt");
  const cover = path.join(dir, "cover.jpg");
  const png = path.join(dir, "cover.png");
  fs.writeFileSync(video, "v"); fs.writeFileSync(caption, "A short"); fs.writeFileSync(cover, "j"); fs.writeFileSync(png, "p");
  const base = { queuePath: path.join(dir, "queue.json"), validate: () => {}, supabaseFactory: async () => { throw new Error("network"); } };
  const result = await run({ ...base, args: [video, "--key", "episode-12", "--caption-file", caption, "--cover", cover] });
  assert.equal(result.entry.cover_path, "brand/reel-covers/episode-12.jpg");
  await assert.rejects(run({ ...base, args: [video, "--key", "episode-12", "--caption-file", caption, "--cover", png] }), /JPEG/);
});
