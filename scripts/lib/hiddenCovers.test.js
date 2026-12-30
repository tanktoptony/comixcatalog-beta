import test from "node:test";
import assert from "node:assert/strict";
import { thumbPath, privatePaths, hiddenRecord, listingUsesPath, cacheKeysFor, idsToHide } from "./hiddenCovers.js";

test("thumb and private paths follow the bucket layout", () => {
  assert.equal(thumbPath("comicvine/x/vol-1/2-y.jpg"), "w400/comicvine/x/vol-1/2-y.jpg.webp");
  assert.equal(thumbPath(null), null);
  assert.deepEqual(privatePaths("a/b.jpg"), { original: "original/a/b.jpg", thumb: "thumb/a/b.jpg.webp" });
  assert.equal(privatePaths(""), null);
});

test("hiddenRecord keeps the whole row and the keys the triggers match on", () => {
  const cover = { id: "c1", gcd_issue_id: "42", series_gcd_id: 7, issue_number: "3", source: "comicvine", external_issue_id: "999", storage_path: "p.jpg", extra: true };
  const r = hiddenRecord("cover", cover, { hiddenBy: "test" });
  assert.equal(r.kind, "cover");
  assert.equal(r.row_id, "c1");
  assert.equal(r.gcd_issue_id, 42);
  assert.equal(r.external_issue_id, "999");
  assert.equal(r.source_image_id, null);
  assert.equal(r.reason, "nudity");
  assert.deepEqual(r.row_data, cover);

  const v = hiddenRecord("variant", { id: "v1", source: "comicvine", source_image_id: 123, gcd_issue_id: null, storage_path: "v.jpg", external_issue_id: "ignored" }, { reason: "nudity (cover hidden)" });
  assert.equal(v.source_image_id, "123");
  assert.equal(v.external_issue_id, null);
  assert.equal(v.issue_number, null);
  assert.equal(v.gcd_issue_id, null);
  assert.equal(v.reason, "nudity (cover hidden)");

  assert.throws(() => hiddenRecord("other", cover));
  assert.throws(() => hiddenRecord("cover", {}));
});

test("listingUsesPath matches the bare path or a URL ending in it, nothing looser", () => {
  assert.equal(listingUsesPath("a/b.jpg", "a/b.jpg"), true);
  assert.equal(listingUsesPath("https://x/storage/v1/object/public/canonical-covers/a/b.jpg", "a/b.jpg"), true);
  assert.equal(listingUsesPath("aa/b.jpg", "a/b.jpg"), false);
  assert.equal(listingUsesPath("a/b.jpg.webp", "a/b.jpg"), false);
  assert.equal(listingUsesPath(null, "a/b.jpg"), false);
});

test("cacheKeysFor makes one card key per real issue id", () => {
  assert.deepEqual(cacheKeysFor([5, "5", null, 0, -1, "x", 12]), ["gcd-5", "gcd-12"]);
});

test("idsToHide takes only the verdicts asked for", () => {
  const results = [
    { kind: "cover", id: "c1", verdict: "nudity" },
    { kind: "cover", id: "c2", verdict: "implied" },
    { kind: "variant", id: "v1", verdict: "nudity" },
    { kind: "cover", id: "c1", verdict: "nudity" },
    { kind: "cover", id: "c3", verdict: "none" },
    null,
  ];
  assert.deepEqual(idsToHide(results), { covers: ["c1"], variants: ["v1"] });
  assert.deepEqual(idsToHide(results, ["nudity", "implied"]), { covers: ["c1", "c2"], variants: ["v1"] });
});
