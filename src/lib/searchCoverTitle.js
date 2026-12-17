// Cover titles: members search the name printed big on the cover, and GCD
// files many books under a shorter name. "The Mighty Avengers 243" is
// Avengers #243, "Superman in Action Comics 695" is Action Comics #695,
// "Batman: Legends of the Dark Knight 15" is Legends of the Dark Knight #15
// (the "Batman:" name only starts at #37), "Peter Parker, The Spectacular
// Spider-Man 84" is The Spectacular Spider-Man #84. Before this, each of those
// searches showed other books and the member filed a request for a book we
// had (Dec 2026: most of the 88 settled requests were books already here).
//
// The shorter names are only tried when the full name doesn't find the
// asked-for issue, and only their exact issue matches are added, ahead of
// what the full name found.

import { commaTheAlias, giveawayEvent } from "./import/import.js";
import { issueNumberMatches } from "./searchIssueMatch.js";

const GIVEAWAY_PHRASE = /\(?\s*\b(?:free comic book day|fcbd|comics? giveaway day|halloween comic ?fest)\b(?:\s+(?:19|20)\d{2})?\s*\)?/gi;

function tidy(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .replace(/^[\s:,\-–—/]+|[\s:,\-–—/]+$/g, "")
    .trim();
}

// The book's own name without the giveaway event around it:
// "Tons of Strange: Free Comic Book Day 2024" and "Tons of Strange (Free
// Comic Book Day)" are both "Tons of Strange". Null when there is no event.
export function withoutGiveaway(title) {
  const text = String(title ?? "");
  if (!GIVEAWAY_PHRASE.test(text)) return null;
  GIVEAWAY_PHRASE.lastIndex = 0;
  const rest = tidy(text.replace(GIVEAWAY_PHRASE, " ").replace(/^(?:19|20)\d{2}\b/, " "));
  return rest || null;
}

// Shorter names to retry a cover title with, most likely first, at most four.
// The giveaway name (withoutGiveaway) is not one of them: "Free Comic Book
// Day 2023: Uncanny Avengers #1" is not Uncanny Avengers #1. It is tried on
// its own and only a giveaway book counts (giveawayHits).
export function coverTitleAlternates(title) {
  const text = tidy(title);
  if (!text || withoutGiveaway(text)) return [];
  const out = [];
  const add = (value) => {
    const next = tidy(value);
    if (!next || !/[a-z]/i.test(next)) return;
    const key = next.toLowerCase();
    if (key === text.toLowerCase() || out.some((have) => have.toLowerCase() === key)) return;
    out.push(next);
  };

  // "Peter Parker, The Spectacular Spider-Man": the indicia name.
  add(commaTheAlias(text));
  // "Batman: Legends of the Dark Knight", "Heroes Return: The Invincible Iron Man".
  const afterColon = text.match(/^[^:]+:\s*(.+)$/);
  if (afterColon) add(afterColon[1]);
  // "Superman in Action Comics": a name of one or two words, then "in".
  const afterIn = text.match(/^\S+(?:\s+\S+)?\s+in\s+(\S.*)$/i);
  if (afterIn && afterIn[1].split(/\s+/).length >= 2) add(afterIn[1]);
  // "The Mighty Avengers", "The Invincible Iron Man": the cover's adjective.
  for (const base of [text, ...out]) {
    const adjective = base.match(/^the\s+\S+\s+(\S.*)$/i);
    if (adjective) add(adjective[1]);
  }
  return out.slice(0, 4);
}

const UNNUMBERED = new Set(["[nn]", "nn", "(nn)"]);
export function isUnnumbered(value) {
  return UNNUMBERED.has(String(value ?? "").trim().toLowerCase());
}

// Whether a result row is the asked-for issue (either number of a
// "17 (639)" issue counts). A one-shot is filed with no number ("[nn]"), and
// members ask for it as #1.
export function isAskedIssue(issueNumber, asked) {
  if (!asked || !String(issueNumber ?? "").trim()) return false;
  if (issueNumberMatches(issueNumber, asked)) return true;
  return Number(asked) === 1 && isUnnumbered(issueNumber);
}

// Whether the full name's result needs the shorter names: it found nothing,
// or an issue number was asked for and none of its rows is that issue.
export function needsCoverTitleRetry(rows, asked) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return true;
  return Boolean(asked) && !list.some((row) => isAskedIssue(row.issue_number, asked));
}

// The rows a shorter name adds: its exact issue matches when a number was
// asked for, otherwise everything it found.
export function coverTitleHits(rows, asked) {
  const list = Array.isArray(rows) ? rows : [];
  return asked ? list.filter((row) => isAskedIssue(row.issue_number, asked)) : list;
}

// What the giveaway name may add: books filed with no number under a series
// whose name carries a giveaway event ("Tons of Strange: Free Comic Book Day
// 2024"), never the regular series that shares the name.
export function giveawayHits(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => isUnnumbered(row.issue_number) && giveawayEvent(row.series_title));
}

export function mergeCoverTitleHits(hits, rows) {
  const seen = new Set();
  const out = [];
  for (const row of [...(hits ?? []), ...(rows ?? [])]) {
    const key = String(row?.id ?? "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}
