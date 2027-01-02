import assert from "node:assert/strict";
import test from "node:test";
import {
  EXCITED_PICKS,
  excitedSeriesGcdIds,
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

const catalogPick = (key, ids, extra = {}) => ({ key, title: key, note: key, seriesGcdIds: ids, ...extra });

test("catalog picks need a covered series; status and video picks always show", () => {
  const rows = new Map([[1, series(1)], [2, series(2, false)]]);
  const picks = [
    catalogPick("covered", [1]),
    catalogPick("no-cover", [2]),
    { key: "book", status: "Out February 3" },
    { key: "trailer", video: "vRq5f75XuyU", status: "Disney+" },
  ];
  assert.deepEqual(resolveExcitedPicks(rows, picks, "2027-01-04").map((p) => p.key), ["covered", "book", "trailer"]);
});

test("a multi-series pick keeps every covered series in editorial order", () => {
  const rows = new Map([[3, series(3)], [1, series(1)], [2, series(2)]]);
  const [result] = resolveExcitedPicks(rows, [
    catalogPick("line", [1, 2, 3]),
    { key: "b", status: "x" },
    { key: "c", status: "y" },
  ], "2027-01-04");
  assert.deepEqual(result.series.map((item) => item.gcdId), [1, 2, 3]);
});

test("a note link points at its series page", () => {
  const rows = new Map([[1, series(1)], [9, series(9)]]);
  const [result] = resolveExcitedPicks(rows, [
    catalogPick("linked", [1], { noteLink: { text: "x", seriesGcdId: 9 } }),
    { key: "b", status: "x" },
    { key: "c", status: "y" },
  ], "2027-01-04");
  assert.equal(result.noteLinkHref, "/series/db-9");
  assert.deepEqual(excitedSeriesGcdIds([catalogPick("linked", [1], { noteLink: { text: "x", seriesGcdId: 9 } })]), [1, 9]);
});

test("hides the section when fewer than three picks are showable", () => {
  assert.deepEqual(resolveExcitedPicks(new Map(), [
    { key: "a", status: "x" },
    { key: "b", status: "y" },
  ], "2027-01-04"), []);
});

test("a pick shows only inside its from and until dates, both days included", () => {
  const pick = { key: "show", from: "2027-01-05", until: "2027-01-27" };
  assert.equal(isPickLive(pick, "2027-01-04"), false);
  assert.equal(isPickLive(pick, "2027-01-05"), true);
  assert.equal(isPickLive(pick, "2027-01-27"), true);
  assert.equal(isPickLive(pick, "2027-01-28"), false);
  assert.equal(isPickLive({ key: "always" }, "2030-01-01"), true);
});

test("expired picks drop out, and the section hides once fewer than three are left", () => {
  const picks = [
    { key: "trailer", video: "vRq5f75XuyU", status: "Disney+", until: "2027-01-27" },
    { key: "ours", video: "hxGRBypv0ts", status: "Power Profile", ours: true },
    { key: "book", status: "February 3" },
    { key: "old", status: "Out now", until: "2026-12-31" },
  ];
  assert.deepEqual(resolveExcitedPicks(new Map(), picks, "2027-01-04").map((p) => p.key), ["trailer", "ours", "book"]);
  assert.deepEqual(resolveExcitedPicks(new Map(), picks, "2027-02-01"), []);
});

test("the live list is well formed: unique keys, an end date, copy without em dashes", () => {
  const keys = new Set();
  for (const pick of EXCITED_PICKS) {
    assert.ok(pick.key && !keys.has(pick.key), `duplicate or missing key ${pick.key}`);
    keys.add(pick.key);
    assert.match(pick.until ?? "", /^\d{4}-\d{2}-\d{2}$/, `${pick.key} needs an until date`);
    assert.ok(pick.title && pick.note && pick.label, `${pick.key} needs a title, label and note`);
    assert.ok(!/\u2014/.test(pick.note + pick.title + (pick.status ?? "")), `${pick.key} has an em dash`);
    if (pick.video) assert.match(pick.video, /^[A-Za-z0-9_-]{11}$/);
    assert.ok(pick.video || pick.status || pick.seriesGcdIds?.length, `${pick.key} has nothing to show`);
  }
});
