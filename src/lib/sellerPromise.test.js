import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DEFECTS, PHOTO_RULE, SELLER_PROMISE, inPhotoGrace, photoGaps, requiredPhotoKinds, validateDefects } from "./sellerPromise.js";

test("photo rules mirror the seller promise", () => {
  assert.deepEqual(requiredPhotoKinds({ slabbed: false, priceCents: 9999 }), ["front", "back", "spine", "interior"]);
  assert.deepEqual(requiredPhotoKinds({ slabbed: false, priceCents: 10000 }), ["front", "back", "spine", "interior", "closeup", "closeup"]);
  assert.deepEqual(requiredPhotoKinds({ slabbed: true, priceCents: 100 }), ["front", "back", "slab_label"]);
  assert.deepEqual(photoGaps([{ kind: "front" }, { kind: "back" }, { kind: "spine" }, { kind: "interior" }, { kind: "defect" }], { slabbed: false, priceCents: 10000 }), ["closeup"]);
});
test("grace and defects are validated", () => {
  assert.equal(inPhotoGrace("2026-12-20T00:00:00Z", "2026-12-30T00:00:00Z"), true);
  assert.equal(inPhotoGrace("2026-12-24T06:00:00Z", "2026-12-30T00:00:00Z"), false);
  assert.deepEqual(validateDefects(null), { defects: null });
  assert.deepEqual(validateDefects(["creases", "creases"]), { defects: ["creases"] });
  assert.match(validateDefects(["unknown"]).error, /recognized/);
});
test("SQL and JS seller promise constants stay aligned", async () => {
  const sql = await readFile(new URL("../../scripts/migrations/0129_seller_promise.sql", import.meta.url), "utf8");
  assert.match(sql, new RegExp(`select '${SELLER_PROMISE.version}'`));
  assert.match(sql, new RegExp(PHOTO_RULE.listedBefore));
  assert.match(sql, new RegExp(PHOTO_RULE.graceUntil));
  assert.match(sql, new RegExp(String(PHOTO_RULE.closeupsFromCents)));
  for (const [id] of DEFECTS) assert.match(sql, new RegExp(id));
});
