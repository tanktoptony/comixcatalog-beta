// How the issue run on a series page is shown: covers or a list, which
// issues (all, keys, the ones you own, the ones you're missing, your
// wantlist), the sort, and which block of 100 is on screen. All of it lives
// in the address bar so Back from an issue page lands on the same block.
//
// Dec 28, 2026 (Tony picked it from the redesign mockups): The Amazing
// Spider-Man rendered 650 big cards in one endless scroll with no way to
// jump to #300 or see only what you own.

import { runIndexForNumber } from "./seriesRun.js";

export const RUN_VIEWS = ["covers", "list"];
export const RUN_FILTERS = ["all", "keys", "own", "missing", "want"];
export const RUN_SORTS = ["issue-asc", "issue-desc", "year-asc", "year-desc"];
export const RUN_PAGE_SIZE = 100;
export const DEFAULT_RUN_VIEW = Object.freeze({ view: "covers", show: "all", sort: "issue-asc", block: 1 });

// Keys this module owns; every other query key (own=1 and so on) is kept.
const KEYS = ["view", "show", "sort", "block"];

function get(params, key) {
  if (!params) return null;
  if (typeof params.get === "function") return params.get(key);
  const value = params[key];
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

export function readRunView(params) {
  const view = get(params, "view");
  const show = get(params, "show");
  const sort = get(params, "sort");
  const block = Number.parseInt(get(params, "block") ?? "", 10);
  return {
    view: RUN_VIEWS.includes(view) ? view : DEFAULT_RUN_VIEW.view,
    show: RUN_FILTERS.includes(show) ? show : DEFAULT_RUN_VIEW.show,
    sort: RUN_SORTS.includes(sort) ? sort : DEFAULT_RUN_VIEW.sort,
    block: Number.isFinite(block) && block > 1 ? Math.min(block, 1000) : 1,
  };
}

// "" or "?a=b", defaults left out, other keys kept.
export function runViewSearch(currentSearch, state) {
  const params = new URLSearchParams(currentSearch || "");
  for (const key of KEYS) params.delete(key);
  const next = { ...DEFAULT_RUN_VIEW, ...state };
  if (next.view !== DEFAULT_RUN_VIEW.view) params.set("view", next.view);
  if (next.show !== DEFAULT_RUN_VIEW.show) params.set("show", next.show);
  if (next.sort !== DEFAULT_RUN_VIEW.sort) params.set("sort", next.sort);
  if (Number(next.block) > 1) params.set("block", String(next.block));
  const out = params.toString();
  return out ? `?${out}` : "";
}

// What one issue is to the viewer. Owned wins over wantlist, as everywhere.
export function issueRunStatus(issue, { collectionIds, wishlistIds } = {}) {
  const key = String(issue?.id ?? "");
  if (key && collectionIds?.has(key)) return "own";
  if (key && wishlistIds?.has(key)) return "want";
  return null;
}

export function filterRunIssues(issues, show, { collectionIds, wishlistIds, keyIds } = {}) {
  const list = Array.isArray(issues) ? issues : [];
  if (show === "all") return list;
  return list.filter((issue) => {
    const status = issueRunStatus(issue, { collectionIds, wishlistIds });
    if (show === "keys") return Boolean(keyIds?.has(String(issue?.id ?? "")));
    if (show === "own") return status === "own";
    if (show === "want") return status === "want";
    if (show === "missing") return status !== "own";
    return true;
  });
}

// The count beside each filter chip.
export function runFilterCounts(issues, ctx = {}) {
  const counts = { all: 0, keys: 0, own: 0, missing: 0, want: 0 };
  for (const issue of Array.isArray(issues) ? issues : []) {
    counts.all += 1;
    if (ctx.keyIds?.has(String(issue?.id ?? ""))) counts.keys += 1;
    const status = issueRunStatus(issue, ctx);
    if (status === "own") counts.own += 1;
    else counts.missing += 1;
    if (status === "want") counts.want += 1;
  }
  return counts;
}

function numberLabel(issue) {
  const text = String(issue?.issue_number ?? "").trim();
  return text && text !== "[nn]" ? text : "?";
}

// Blocks of up to 100 issues, labelled by the first and last issue in each
// ("#1 to 100"), in whatever order the run is sorted.
export function runBlocks(issues, size = RUN_PAGE_SIZE) {
  const list = Array.isArray(issues) ? issues : [];
  const blocks = [];
  for (let start = 0; start < list.length; start += size) {
    const end = Math.min(list.length, start + size);
    const first = numberLabel(list[start]);
    const last = numberLabel(list[end - 1]);
    blocks.push({
      index: blocks.length + 1,
      start,
      end,
      label: end - start === 1 || first === last ? `#${first}` : `#${first} to ${last}`,
    });
  }
  return blocks;
}

export function clampBlock(block, blockCount) {
  const n = Number(block) || 1;
  if (blockCount < 1) return 1;
  return Math.min(Math.max(1, n), blockCount);
}

// Where a typed "go to" number lands: the issue's position in the list (an
// exact number, else the closest), and the block that holds it. null when
// nothing matches.
export function locateIssue(issues, typed, size = RUN_PAGE_SIZE) {
  const list = Array.isArray(issues) ? issues : [];
  const index = runIndexForNumber(list.map((issue) => ({ n: String(issue?.issue_number ?? "") })), typed);
  if (index < 0) return null;
  return { index, block: Math.floor(index / size) + 1, issue: list[index] };
}
