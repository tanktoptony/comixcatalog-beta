import test from "node:test";
import assert from "node:assert/strict";
import {
  BOX_CODE_RE,
  FREE_BOX_LIMIT,
  MAX_BOXES,
  boxLimitFor,
  boxTitle,
  makeBoxCode,
  nextBoxNumber,
  normalizeBoxCode,
  validateBoxInput,
} from "./boxes.js";

test("box codes use only the unambiguous alphabet", () => {
  let seed = 0;
  const bytes = (n) => Uint8Array.from({ length: n }, () => (seed = (seed * 73 + 41) % 256));
  for (let i = 0; i < 200; i += 1) {
    const code = makeBoxCode(bytes);
    assert.match(code, BOX_CODE_RE);
    assert.doesNotMatch(code, /[01ILO]/);
  }
});

test("bytes above 247 are skipped so no character is favoured", () => {
  const bytes = () => Uint8Array.from([255, 250, 248, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(makeBoxCode(bytes), "234567");
});

test("typed or scanned codes are tidied", () => {
  assert.equal(normalizeBoxCode(" 7k3f-q2 "), "7K3FQ2");
  assert.equal(normalizeBoxCode("7K3F"), null);
  assert.equal(normalizeBoxCode("7K3FQ2X"), null);
  assert.equal(normalizeBoxCode(null), null);
  // O and I/L map to 0 and 1, which codes never use, so a misread can't
  // silently open someone else's box.
  assert.equal(normalizeBoxCode("7K3FQO"), null);
});

test("founders, Collector+ and Pro get unlimited boxes, others a few", () => {
  assert.equal(boxLimitFor({}), FREE_BOX_LIMIT);
  assert.equal(boxLimitFor({ is_founding_collector: true }), MAX_BOXES);
  assert.equal(boxLimitFor({ membership_tier: "collector_plus" }), MAX_BOXES);
  assert.equal(boxLimitFor({ is_pro: true }), MAX_BOXES);
  assert.equal(boxLimitFor(null), FREE_BOX_LIMIT);
});

test("the next box number fills the first gap", () => {
  assert.equal(nextBoxNumber([]), 1);
  assert.equal(nextBoxNumber([1, 2, 4]), 3);
  assert.equal(nextBoxNumber([2, 3]), 1);
});

test("box input is trimmed and checked", () => {
  assert.deepEqual(validateBoxInput({ name: "  90s   X-Men ", range_note: "", place: "Closet" }), {
    value: { name: "90s X-Men", range_note: null, place: "Closet" },
  });
  assert.ok(validateBoxInput({ name: "" }).error);
  assert.ok(validateBoxInput({ name: "x".repeat(81) }).error);
  assert.ok(validateBoxInput({ name: "ok", place: 5 }).error);
  assert.deepEqual(validateBoxInput({ place: "Shelf 2" }, { partial: true }), { value: { place: "Shelf 2" } });
  assert.ok(validateBoxInput({}, { partial: true }).error);
});

test("box titles read Box N: name", () => {
  assert.equal(boxTitle({ number: 3, name: "90s X-Men" }), "Box 3: 90s X-Men");
});
