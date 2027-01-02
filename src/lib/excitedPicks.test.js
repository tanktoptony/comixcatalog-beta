import assert from "node:assert/strict";
import test from "node:test";
import {
  EXCITED_PICKS,
  isPickLive,
  resolveExcitedPicks,
} from "./excitedPicks.js";

function series(id, cover = true) {
  return {
    id: `db-${id}`,
    gcdId: id,
    title: `Series ${id}`,
    cover: cover ? `https://example.com/${id}.webp` : null,
  };
}

test("keeps only series picks with a cover and always keeps the status pick", () => {
  const rows = new Map([
    [240077, series(240077)],
    [239340, series(239340, false)],
    [240351, series(240351)],
  ]);

  const result = resolveExcitedPicks(rows);

  assert.deepEqual(result.map((pick) => pick.key), [
    "midnight",
    "magneto",
    "forever-home",
  ]);
});

test("keeps every available Midnight cover in editorial order", () => {
  const rows = new Map([
    [240077, series(240077)],
    [240953, series(240953)],
    [240078, series(240078)],
  ]);
  const midnight = EXCITED_PICKS.find((pick) => pick.key === "midnight");

  const [result] = resolveExcitedPicks(rows, [
    midnight,
    EXCITED_PICKS[1],
    { ...EXCITED_PICKS[2], status: "Test status" },
  ]);

  assert.deepEqual(
    result.series.map((item) => item.gcdId),
    [240077, 240953, 240078]
  );
});

test("hides the section when fewer than three picks are showable", () => {
  const rows = new Map([[240077, series(240077)]]);

  assert.deepEqual(resolveExcitedPicks(rows, [
    EXCITED_PICKS[0],
    EXCITED_PICKS[1],
  ]), []);
});

test("a pick shows only inside its from and until dates, both days included", () => {
  const pick = { key: "show", from: "2027-01-05", until: "2027-01-27" };
  assert.equal(isPickLive(pick, "2027-01-04"), false);
  assert.equal(isPickLive(pick, "2027-01-05"), true);
  assert.equal(isPickLive(pick, "2027-01-27"), true);
  assert.equal(isPickLive(pick, "2027-01-28"), false);
  assert.equal(isPickLive({ key: "always" }, "2030-01-01"), true);
});

test("video picks show without a catalog series, and expired picks drop out", () => {
  const picks = [
    { key: "trailer", video: "vRq5f75XuyU", status: "Disney+ \u00b7 Jan 13", until: "2027-01-27" },
    { key: "ours", video: "hxGRBypv0ts", status: "Power Profile", ours: true },
    { key: "book", status: "February 3" },
    { key: "old", status: "Out now", until: "2026-12-31" },
  ];
  assert.deepEqual(resolveExcitedPicks(new Map(), picks, "2027-01-04").map((p) => p.key), ["trailer", "ours", "book"]);
  assert.deepEqual(resolveExcitedPicks(new Map(), picks, "2027-02-01"), []);
});
