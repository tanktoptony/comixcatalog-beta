import test from "node:test";
import assert from "node:assert/strict";
import {
  booksLabel,
  boxMoveIds,
  bulkActions,
  groupState,
  listIssueIds,
  listResultMessage,
  pruneSelection,
  saleChangeIds,
  selectedItems,
  toggleGroup,
  toggleId,
} from "./librarySelection.js";

const items = [
  { id: "a", status: "owned", gcd_issue_id: 10 },
  { id: "b", status: "for_sale", gcd_issue_id: 11 },
  { id: "c", status: "wishlist", gcd_issue_id: 12 },
  { id: "d", status: "owned", gcd_issue_id: 10 }, // second copy of #10
  { id: "e", status: "owned", gcd_issue_id: null, comic_id: "x" }, // member-added, no catalog link
];

test("one tap picks a book and a second tap drops it", () => {
  const one = toggleId(new Set(), "a");
  assert.deepEqual([...one], ["a"]);
  assert.deepEqual([...toggleId(one, "a")], []);
});

test("a series tile picks the whole series, or clears it when all are picked", () => {
  const some = new Set(["a"]);
  const all = toggleGroup(some, ["a", "b", "c"]);
  assert.deepEqual([...all].sort(), ["a", "b", "c"]);
  assert.equal(groupState(all, ["a", "b", "c"]), "all");
  assert.equal(groupState(some, ["a", "b", "c"]), "some");
  assert.equal(groupState(new Set(), ["a"]), "none");
  assert.deepEqual([...toggleGroup(all, ["a", "b", "c"])], []);
  // Other picks stay put.
  assert.deepEqual([...toggleGroup(new Set(["z"]), ["a"])].sort(), ["a", "z"]);
});

test("picks follow the library and lose books removed elsewhere", () => {
  const picked = new Set(["a", "c", "gone"]);
  assert.deepEqual(selectedItems(items, picked).map((i) => i.id), ["a", "c"]);
  assert.deepEqual([...pruneSelection(picked, items)].sort(), ["a", "c"]);
  const clean = new Set(["a"]);
  assert.equal(pruneSelection(clean, items), clean);
});

test("the bar offers only what fits the picked books", () => {
  assert.deepEqual(bulkActions(items), { count: 5, box: true, sell: 3, unsell: 1, list: 3, remove: 5 });
  const wants = bulkActions([items[2]]);
  assert.equal(wants.box, false);
  assert.equal(wants.sell, 0);
  assert.equal(wants.list, 1);
  assert.equal(bulkActions([]).count, 0);
});

test("sale changes touch only books that change", () => {
  assert.deepEqual(saleChangeIds(items, true), ["a", "d", "e"]);
  assert.deepEqual(saleChangeIds(items, false), ["b"]);
});

test("boxes take only books you have", () => {
  assert.deepEqual(boxMoveIds(items), ["a", "b", "d", "e"]);
});

test("a list gets each catalog issue once and skips unlinked books", () => {
  assert.deepEqual(listIssueIds(items), [10, 11, 12]);
  assert.deepEqual(listIssueIds([{ gcd_issue_id: "13" }, { gcd_issue_id: "x" }]), [13]);
});

test("result lines read plainly", () => {
  assert.equal(booksLabel(1), "1 book");
  assert.equal(booksLabel(1200), "1,200 books");
  assert.equal(
    listResultMessage({ added: 3, already: 1, skipped: 1, title: "Venom keys" }),
    "Added 3 books to Venom keys, 1 book already on it, 1 book not linked to the catalog."
  );
  assert.equal(listResultMessage({ title: "X" }), "Nothing to add to X.");
});
