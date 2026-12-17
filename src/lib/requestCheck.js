// "Is this it?" on the request form. Most book requests were for books the
// catalog already had (Dec 2026: 88 of the first 103 settled), typed the way
// the cover prints them. Before a request is sent, what the member typed runs
// through the import matcher (resolveImportRows), as written and then under
// the shorter cover-title names search uses. Only an exact match is offered,
// and the member decides: the request still goes in if they say no.

import { coverTitleAlternates } from "./searchCoverTitle.js";

const clean = (value, max) => String(value ?? "").trim().slice(0, max);

// The matcher rows for one request: the title as typed first, then each
// shorter name, all with the same issue, year and publisher.
export function requestCheckRows(input) {
  const title = clean(input?.title, 200);
  if (!title) return [];
  const issue = clean(input?.issue_number, 20);
  const publisher = clean(input?.publisher, 120);
  const yearText = clean(input?.year, 4);
  const year = /^(?:18|19|20)\d{2}$/.test(yearText) ? yearText : "";
  return [title, ...coverTitleAlternates(title)].map((series, i) => ({
    i, series, issue, publisher, issue_year: year,
  }));
}

// The first exact match, in the order the rows were tried. A pick between
// volumes is not offered: the member would be choosing blind.
export function pickRequestMatch(results) {
  const matched = (Array.isArray(results) ? results : [])
    .filter((result) => result?.result === "matched" && result.gcd_issue_id != null)
    .sort((a, b) => a.i - b.i);
  return matched[0] ?? null;
}

// Whether a matched book fits the year the member typed (none typed: yes).
// The year may be the cover year or the year the run began, so a book from
// after it fits, but not one from before it: "Fantastic Four #1-22 (2025)"
// is not Fantastic Four #122 from 1972. A book filed with no number, asked
// for by a number, has to be from that year: "Star Wars: Chewbacca #001
// (2015)" is the 2015 #1, not the 2016 collection. Asked for with no number
// (a trade), a year either side is fine: members type the release year and
// GCD often dates a trade a year off (The Darkhold, 2022 vs 2021).
export function matchFitsYear({ typedYear, matchYear, unnumbered, typedNumber = "" }) {
  const typed = Number(typedYear);
  const year = Number(matchYear);
  if (!/^(?:18|19|20)\d{2}$/.test(String(typedYear ?? "").trim()) || !year) return true;
  if (unnumbered) return String(typedNumber ?? "").trim() ? year === typed : Math.abs(year - typed) <= 1;
  return year >= typed - 1;
}

// What the form compares to know whether it already checked these words.
export function requestCheckKey(input) {
  return ["title", "issue_number", "year", "publisher"]
    .map((key) => clean(input?.[key], 200).toLowerCase())
    .join("|");
}
