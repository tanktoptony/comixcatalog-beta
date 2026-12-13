import test from "node:test";
import assert from "node:assert/strict";
import { parseOrphanId } from "./orphanId.js";
import { parseLibraryInput, addAliasesToIds } from "./libraryInput.js";

test("parseOrphanId validates cv orphan ids", () => {
  assert.deepEqual(parseOrphanId("cv-213774-26"), { seriesGcdId: 213774, base: "26" });
  assert.deepEqual(parseOrphanId("cv-213774-½"), { seriesGcdId: 213774, base: "½" });
  for (const id of ["cv-x-1", "cv-0-1", "gcd-5", "282848dc-0000-0000-0000-000000000000"]) {
    assert.equal(parseOrphanId(id), null);
  }
});

test("library input does not pass a cv id as a comic id", () => {
  const parsed = parseLibraryInput("cv-213774-26");
  assert.equal(parsed.comic_id, null);
  assert.equal(/^cv-/.test("550e8400-e29b-41d4-a716-446655440000"), false);
});

test("aliases add the cv key when its uuid is collected", () => {
  const ids = addAliasesToIds(new Set(["U"]), new Map([["cv-1-2", "U"]]),);
  assert.deepEqual([...ids].sort(), ["U", "cv-1-2"]);
});
