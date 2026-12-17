// The run strip on an issue page: every issue of the series as a cover you
// can scroll or scrub through, instead of stepping one ← / → link at a time
// (mr_o_bil, Dec 17, 2026: "a scroller that had the issues covers ... so you
// could go right to the number").
//
// Built from the series page's own payload (/api/series/[id], one base issue
// per number, covers already resolved), so the strip and the series page
// always agree on what's in the run.

import { baseIssueNumber, compareIssueNumbers } from "./coverMatch.js";
import { coverThumb } from "./coverThumb.js";

// Long runs (Detective Comics, Amazing Spider-Man) pass 1,000 issues; past
// this the payload and the tile count stop being worth it.
export const RUN_MAX_ISSUES = 2000;

// The slim list the strip draws: [{ id, n, year, cover }], in run order.
export function runFromSeries(series) {
  const issues = Array.isArray(series?.issues) ? series.issues : [];
  return issues
    .filter((issue) => issue && typeof issue.id === "string")
    .map((issue) => ({
      id: issue.id,
      n: issue.issue_number == null ? "" : String(issue.issue_number),
      year: Number.isFinite(Number(issue.release_year)) && issue.release_year != null ? Number(issue.release_year) : null,
      cover: issue.cover ? coverThumb(issue.cover) : null,
    }))
    .sort((a, b) => compareIssueNumbers(a.n, b.n) || (a.year ?? 0) - (b.year ?? 0))
    .slice(0, RUN_MAX_ISSUES);
}

// Where this issue sits in the run: its own id first, then (when the series
// list carries a different printing of the same number) its base number.
// -1 when it isn't in the run.
export function runIndexOf(run, { id, issueNumber } = {}) {
  if (!Array.isArray(run) || !run.length) return -1;
  if (id) {
    const exact = run.findIndex((issue) => issue.id === id);
    if (exact >= 0) return exact;
  }
  const base = baseIssueNumber(issueNumber);
  if (base == null) {
    const text = String(issueNumber ?? "").trim();
    return text ? run.findIndex((issue) => issue.n === text) : -1;
  }
  return run.findIndex((issue) => baseIssueNumber(issue.n) === base);
}

// The tile a typed "go to" number means: the same base number, else the
// closest number in the run. -1 for an empty run or nothing typed.
export function runIndexForNumber(run, typed) {
  if (!Array.isArray(run) || !run.length) return -1;
  const text = String(typed ?? "").trim().replace(/^#\s*/, "");
  if (!text) return -1;
  const exact = run.findIndex((issue) => issue.n.toLowerCase() === text.toLowerCase());
  if (exact >= 0) return exact;
  const wantedBase = baseIssueNumber(text);
  if (wantedBase == null) return -1;
  const wanted = Number(wantedBase);
  let best = -1;
  let bestGap = Infinity;
  run.forEach((issue, index) => {
    const base = baseIssueNumber(issue.n);
    if (base == null) return;
    const n = Number(base);
    const gap = Math.abs(n - wanted);
    if (gap < bestGap) {
      best = index;
      bestGap = gap;
    }
  });
  return best;
}
