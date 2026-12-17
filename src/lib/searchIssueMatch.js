// Issue numbers as search compares them.
//
// GCD writes Marvel's Legacy-era books with both numbers: Uncanny X-Men
// (2019) #17 is "17 (639)", Amazing Spider-Man (2018) #1 is "1 (802)". Search
// compared the number exactly, so "uncanny x-men 17" never found it (Dec 16,
// 2026, while checking the member tips). Either number now counts.

const DUAL = /^\s*([^\s()]+)\s*\(\s*([^\s()]+)\s*\)\s*$/;

// The numbers a written issue number answers to: "17 (639)" is 17 and 639.
export function issueNumberParts(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return [];
  const dual = text.match(DUAL);
  return dual ? [dual[1], dual[2]] : [text];
}

function sameNumber(a, b) {
  if (a === b) return true;
  const x = Number(a);
  const y = Number(b);
  return !Number.isNaN(x) && !Number.isNaN(y) && x === y;
}

export function issueNumberMatches(value, asked) {
  const want = String(asked ?? "").trim().toLowerCase();
  if (!want) return false;
  return issueNumberParts(value).some((part) => sameNumber(part, want));
}

// PostgREST filter for the issue rows worth asking for: the number as
// written, and either side of a two-number issue.
export function issueNumberOrFilter(asked) {
  const want = String(asked ?? "").trim();
  if (!want || /[",()*\\]/.test(want)) return null;
  return [`issue_number.eq."${want}"`, `issue_number.like."${want} (*"`, `issue_number.like."* (${want})"`].join(",");
}

// "uncanny x-men 2019" and "x-men (1991)": a title ending in the year its run
// began. Null when there is none. The year is only used when a run of that
// exact title began that year, so "Spider-Man 2099" stays a title.
export function trailingTitleYear(title) {
  const match = String(title ?? "").trim().match(/^(.*\S)\s+\(?((?:19|20)\d{2})\)?$/);
  if (!match) return null;
  return { title: match[1].trim(), year: Number(match[2]) };
}
