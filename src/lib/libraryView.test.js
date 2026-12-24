import assert from "node:assert/strict";
import test from "node:test";
import { buildLibraryItems, endOfRowIndex, firstVisibleLetter, formatRanges, groupLibraryRows } from "./libraryView.js";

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
