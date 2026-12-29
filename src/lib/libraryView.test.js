import assert from "node:assert/strict";
import test from "node:test";
import { buildLibraryItems, endOfRowIndex, firstVisibleLetter, formatRanges, groupLibraryRows, runWithGaps, shortSeriesTitles } from "./libraryView.js";

test("an owned row created outside the client remains visible before hydration", () => {
  const transferred = { id: "b3ea4e78-5f6c-48d0-9544-b11bf9788c52", status: "owned", gcd_issue_id: 370589, comic_id: null };
  const items = buildLibraryItems([transferred], {}, "owned");
  const groups = groupLibraryRows(items);
  assert.equal(items.length, 1);
  assert.equal(items[0].libraryKey, "gcd-370589");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items[0].id, transferred.id);
});

test("unhydrated issues do not collapse into one placeholder series row", () => {
  const collections = [
    { id: "transfer", status: "owned", gcd_issue_id: 370589 },
    { id: "import", status: "owned", gcd_issue_id: 999999 },
  ];
  const groups = groupLibraryRows(buildLibraryItems(collections, {}, "owned"));
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((group) => group.items[0].id), ["transfer", "import"]);
});

test("series grouping prefers the GCD series identity", () => {
  const items = [
    { id: "a", hydrated: true, comic: { title: "X-Men", seriesGcdId: 10, issueNumber: "1" } },
    { id: "b", hydrated: true, comic: { title: "X-Men", seriesGcdId: 11, issueNumber: "1" } },
  ];
  assert.deepEqual(groupLibraryRows(items).map((group) => group.key), ["s:10", "s:11"]);
});

test("range formatting sorts numeric issues and keeps nonnumeric issues", () => {
  const items = ["12", "2", "3", "9", "Annual"].map((issueNumber) => ({ comic: { issueNumber } }));
  assert.equal(formatRanges(items), "#2-3, #9, #12, #Annual");
});

test("the shelf expander ends on the last tile in its row", () => {
  assert.equal(endOfRowIndex(0, 3, 8), 2);
  assert.equal(endOfRowIndex(4, 3, 8), 5);
  assert.equal(endOfRowIndex(7, 3, 8), 7);
});

test("first visible letter ignores a leading The", () => {
  assert.equal(firstVisibleLetter("The Avengers"), "A");
  assert.equal(firstVisibleLetter("1984"), "#");
});

test("look-alike series drop the shared name before the colon", () => {
  const short = shortSeriesTitles([
    "The Amazing Spider-Man",
    "The Amazing Spider-Man: Hit-Monkey",
    "The Amazing Spider-Man: Double Trouble",
    "Batman: The Long Halloween",
    "Spider-Man",
    "Spider-Man 2099",
  ]);
  assert.equal(short.get("The Amazing Spider-Man: Hit-Monkey"), "Hit-Monkey");
  assert.equal(short.get("The Amazing Spider-Man: Double Trouble"), "Double Trouble");
  // Nothing else in view starts with "Batman", so its full name stays.
  assert.equal(short.has("Batman: The Long Halloween"), false);
  assert.equal(short.has("The Amazing Spider-Man"), false);
  assert.equal(short.has("Spider-Man 2099"), false);
});

test("two colon titles sharing a prefix both shorten without the bare series", () => {
  const short = shortSeriesTitles(["X-Men: Legacy", "X-Men: Blue"]);
  assert.equal(short.get("X-Men: Legacy"), "Legacy");
  assert.equal(short.get("X-Men: Blue"), "Blue");
});

const book = (id, issueNumber) => ({ id, comic: { issueNumber } });
const runOf = (count) => Array.from({ length: count }, (_, index) => ({ id: `gcd-${index + 1}`, n: String(index + 1), year: 1992, cover: null }));

test("a short run shows every missing issue in its place", () => {
  const { entries, missingTotal, missingHidden } = runWithGaps(runOf(6), [book("a", "1"), book("b", "3 [Newsstand]")]);
  assert.deepEqual(entries.map((entry) => entry.kind === "owned" ? `own:${entry.item.id}` : `miss:${entry.issue.n}`), ["own:a", "miss:2", "own:b", "miss:4", "miss:5", "miss:6"]);
  assert.equal(missingTotal, 4);
  assert.equal(missingHidden, 0);
});

test("a long run shows only the gaps between the books owned", () => {
  const { entries, missingTotal, missingHidden } = runWithGaps(runOf(900), [book("a", "300"), book("b", "303")]);
  assert.deepEqual(entries.map((entry) => entry.kind === "owned" ? entry.item.id : entry.issue.n), ["a", "301", "302", "b"]);
  assert.equal(missingTotal, 898);
  assert.equal(missingHidden, 896);
});

test("missing tiles stop at the cap and a second copy counts once", () => {
  const { entries, missingHidden } = runWithGaps(runOf(10), [book("a", "1"), book("b", "1")], { cap: 3 });
  assert.equal(entries.filter((entry) => entry.kind === "missing").length, 3);
  assert.equal(entries.filter((entry) => entry.kind === "owned").length, 2);
  assert.equal(missingHidden, 6);
});

test("no run means just the books", () => {
  const { entries, missingTotal } = runWithGaps(null, [book("a", "2"), book("b", "Annual 1")]);
  assert.deepEqual(entries.map((entry) => entry.item.id), ["a", "b"]);
  assert.equal(missingTotal, 0);
});

test("a book hidden by a filter is never shown as missing", () => {
  const { entries } = runWithGaps(runOf(4), [book("a", "1")], { alsoOwned: [book("z", "3")] });
  assert.deepEqual(entries.map((entry) => entry.kind === "owned" ? entry.item.id : entry.issue.n), ["a", "2", "4"]);
});
