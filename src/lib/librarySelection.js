// Picking several books in the library and acting on them at once: move to
// a box, put up for sale or take off sale, add to a list, remove.
//
// Dec 28, 2026 (Tony picked "⋯ menu + bulk bar" in the redesign mockups):
// every one of these was one book at a time, apart from "move everything
// this filter shows" and "list every book for sale".

export const MAX_BULK_LIST_ADDS = 200;

// Toggle one id in a Set, returning a new Set.
export function toggleId(selected, id) {
  const next = new Set(selected);
  const key = String(id);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

// A Series tile selects or clears every book in its series: if all of them
// are already picked it clears them, otherwise it picks them all.
export function toggleGroup(selected, ids) {
  const keys = (ids ?? []).map(String);
  const next = new Set(selected);
  const all = keys.length > 0 && keys.every((key) => next.has(key));
  for (const key of keys) {
    if (all) next.delete(key);
    else next.add(key);
  }
  return next;
}

// "all" | "some" | "none" for a group's checkbox.
export function groupState(selected, ids) {
  const keys = (ids ?? []).map(String);
  if (!keys.length) return "none";
  const count = keys.filter((key) => selected.has(key)).length;
  return count === 0 ? "none" : count === keys.length ? "all" : "some";
}

// Selected rows, in the library's own order. Ids that are no longer in the
// library (removed elsewhere) drop out.
export function selectedItems(items, selected) {
  return (items ?? []).filter((item) => selected.has(String(item.id)));
}

// Drop ids that are no longer in the given list of items.
export function pruneSelection(selected, items) {
  const present = new Set((items ?? []).map((item) => String(item.id)));
  const next = new Set([...selected].filter((id) => present.has(id)));
  return next.size === selected.size ? selected : next;
}

const OWNED = new Set(["owned", "for_sale"]);

// What the bar offers for the picked books. Boxes and sales are for books
// you have; lists and removal work on the wantlist too.
export function bulkActions(items) {
  const list = items ?? [];
  const owned = list.filter((item) => OWNED.has(item.status));
  return {
    count: list.length,
    box: owned.length > 0,
    sell: list.filter((item) => item.status === "owned").length,
    unsell: list.filter((item) => item.status === "for_sale").length,
    list: listIssueIds(list).length,
    remove: list.length,
  };
}

// The status change for "Put up for sale" (owned -> for_sale) or "Take off
// sale" (for_sale -> owned): only the rows that actually change.
export function saleChangeIds(items, toSale) {
  const from = toSale ? "owned" : "for_sale";
  return (items ?? []).filter((item) => item.status === from).map((item) => item.id);
}

// Box moves only take owned or for-sale copies (the route refuses the rest).
export function boxMoveIds(items) {
  return (items ?? []).filter((item) => OWNED.has(item.status)).map((item) => item.id);
}

// Lists hold catalog issues, once each. Books with no catalog link can't go
// on a list; two copies of one issue are one list entry.
export function listIssueIds(items) {
  const seen = new Set();
  const out = [];
  for (const item of items ?? []) {
    const id = Number(item.gcd_issue_id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function booksLabel(n) {
  return n === 1 ? "1 book" : `${n.toLocaleString("en-US")} books`;
}

// One line for the result of adding to a list.
export function listResultMessage({ added = 0, already = 0, failed = 0, skipped = 0, title = "your list" }) {
  const parts = [];
  if (added) parts.push(`Added ${booksLabel(added)} to ${title}`);
  if (already) parts.push(`${booksLabel(already)} already on it`);
  if (skipped) parts.push(`${booksLabel(skipped)} not linked to the catalog`);
  if (failed) parts.push(`${booksLabel(failed)} couldn't be added`);
  if (!parts.length) return `Nothing to add to ${title}.`;
  return `${parts.join(", ")}.`;
}
