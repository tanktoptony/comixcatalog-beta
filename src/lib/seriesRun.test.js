import test from "node:test";
import assert from "node:assert/strict";
import { runFromSeries, runIndexForNumber, runIndexOf } from "./seriesRun.js";

const COVER = "https://x.supabase.co/storage/v1/object/public/canonical-covers/a/b.jpg";

const series = {
  issues: [
    { id: "gcd-10", issue_number: "10", release_year: 1992, cover: COVER },
    { id: "gcd-2", issue_number: "2", release_year: 1991, cover: null },
    { id: "gcd-1", issue_number: "1", release_year: 1991, cover: COVER },
    { id: "gcd-30", issue_number: "30 (471)", release_year: 1994, cover: null },
    { id: "gcd-99", issue_number: "[nn]", release_year: 1995, cover: null },
  ],
};

test("run is in issue order, #2 before #10, unnumbered last", () => {
  const run = runFromSeries(series);
  assert.deepEqual(run.map((issue) => issue.n), ["1", "2", "10", "30 (471)", "[nn]"]);
});

test("covers come back as thumbs, missing covers as null", () => {
  const run = runFromSeries(series);
  assert.equal(run[0].cover, "https://x.supabase.co/storage/v1/object/public/cover-thumbs/w400/a/b.jpg.webp");
  assert.equal(run[1].cover, null);
  assert.equal(run[0].year, 1991);
});

test("bad payloads give an empty run", () => {
  assert.deepEqual(runFromSeries(null), []);
  assert.deepEqual(runFromSeries({ issues: "nope" }), []);
});

test("the current issue is found by id, then by base number", () => {
  const run = runFromSeries(series);
  assert.equal(runIndexOf(run, { id: "gcd-10", issueNumber: "10" }), 2);
  // A newsstand or reprint row of #10 lands on #10's tile.
  assert.equal(runIndexOf(run, { id: "gcd-777", issueNumber: "10 [Newsstand]" }), 2);
  assert.equal(runIndexOf(run, { id: "gcd-778", issueNumber: "30" }), 3);
  assert.equal(runIndexOf(run, { id: "gcd-779", issueNumber: "[nn]" }), 4);
  assert.equal(runIndexOf(run, { id: "gcd-780", issueNumber: "55" }), -1);
  assert.equal(runIndexOf([], { id: "gcd-1" }), -1);
});

test("go to a number: exact, then the closest number in the run", () => {
  const run = runFromSeries(series);
  assert.equal(runIndexForNumber(run, "10"), 2);
  assert.equal(runIndexForNumber(run, "#2"), 1);
  assert.equal(runIndexForNumber(run, "9"), 2);
  assert.equal(runIndexForNumber(run, "500"), 3);
  assert.equal(runIndexForNumber(run, "[nn]"), 4);
  assert.equal(runIndexForNumber(run, ""), -1);
  assert.equal(runIndexForNumber(run, "abc"), -1);
});
