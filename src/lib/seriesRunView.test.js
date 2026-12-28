import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RUN_VIEW,
  clampBlock,
  filterRunIssues,
  locateIssue,
  readRunView,
  runBlocks,
  runFilterCounts,
  runViewSearch,
} from "./seriesRunView.js";

const run = (n) => Array.from({ length: n }, (_, k) => ({ id: `gcd-${1000 + k}`, issue_number: String(k + 1) }));

test("a plain series URL is the default view", () => {
  assert.deepEqual(readRunView(new URLSearchParams("")), { ...DEFAULT_RUN_VIEW });
  assert.deepEqual(readRunView({}), { ...DEFAULT_RUN_VIEW });
});

test("the view round-trips through the URL and keeps other keys", () => {
  const search = runViewSearch("?own=1", { view: "list", show: "missing", sort: "issue-desc", block: 3 });
  assert.equal(search, "?own=1&view=list&show=missing&sort=issue-desc&block=3");
  assert.deepEqual(readRunView(new URLSearchParams(search)), { view: "list", show: "missing", sort: "issue-desc", block: 3 });
  assert.equal(runViewSearch("?view=list&block=2", DEFAULT_RUN_VIEW), "");
});

test("unknown values fall back to the default", () => {
  assert.deepEqual(readRunView(new URLSearchParams("view=wall&show=x&sort=y&block=-4")), { ...DEFAULT_RUN_VIEW });
  assert.equal(readRunView({ block: ["2"] }).block, 2);
});

test("filters split the run by what the viewer owns and wants", () => {
  const issues = run(6);
  const ctx = {
    collectionIds: new Set(["gcd-1000", "gcd-1002"]),
    wishlistIds: new Set(["gcd-1001", "gcd-1002"]),
    keyIds: new Set(["gcd-1000", "gcd-1005"]),
  };
  const ids = (show) => filterRunIssues(issues, show, ctx).map((i) => i.issue_number);
  assert.deepEqual(ids("all"), ["1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(ids("keys"), ["1", "6"]);
  assert.deepEqual(ids("own"), ["1", "3"]);
  // Owned wins over wantlist, so #3 is owned and not a wantlist book.
  assert.deepEqual(ids("want"), ["2"]);
  assert.deepEqual(ids("missing"), ["2", "4", "5", "6"]);
  assert.deepEqual(runFilterCounts(issues, ctx), { all: 6, keys: 2, own: 2, missing: 4, want: 1 });
});

test("a signed-out viewer owns nothing and misses everything", () => {
  const issues = run(3);
  assert.deepEqual(runFilterCounts(issues, {}), { all: 3, keys: 0, own: 0, missing: 3, want: 0 });
  assert.equal(filterRunIssues(issues, "own", {}).length, 0);
});

test("650 issues make seven blocks labelled by their issue numbers", () => {
  const blocks = runBlocks(run(650));
  assert.equal(blocks.length, 7);
  assert.equal(blocks[0].label, "#1 to 100");
  assert.equal(blocks[6].label, "#601 to 650");
  assert.deepEqual([blocks[6].start, blocks[6].end], [600, 650]);
  assert.equal(runBlocks(run(1))[0].label, "#1");
  assert.equal(runBlocks([]).length, 0);
});

test("blocks follow the sort and the filter, not the raw numbers", () => {
  const desc = run(150).reverse();
  assert.equal(runBlocks(desc)[0].label, "#150 to 51");
  const odd = run(30).filter((i) => Number(i.issue_number) % 2);
  assert.equal(runBlocks(odd, 10)[1].label, "#21 to 29");
});

test("a block past the end falls back to the last one", () => {
  assert.equal(clampBlock(9, 7), 7);
  assert.equal(clampBlock(0, 7), 1);
  assert.equal(clampBlock(3, 0), 1);
});

test("go to #300 lands in block 3, and a missing number lands on the closest", () => {
  const issues = run(650);
  assert.deepEqual({ ...locateIssue(issues, "300"), issue: undefined }, { index: 299, block: 3, issue: undefined });
  assert.equal(locateIssue(issues, "#101").block, 2);
  const gappy = run(10).filter((i) => i.issue_number !== "5");
  assert.equal(locateIssue(gappy, "5").issue.issue_number, "4");
  assert.equal(locateIssue(issues, ""), null);
  assert.equal(locateIssue([], "3"), null);
});

test("legacy and lettered numbers are found as typed", () => {
  const issues = [{ id: "a", issue_number: "30 (471)" }, { id: "b", issue_number: "1A" }, { id: "c", issue_number: "2" }];
  assert.equal(locateIssue(issues, "1A").issue.id, "b");
  assert.equal(locateIssue(issues, "30").issue.id, "a");
});
