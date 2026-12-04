// Book requests settled by the barcode on the book (Dec 2026).
//
// A request carries a barcode when the member scanned one the catalog didn't
// know, and often a photo of the cover with the barcode in frame. When that
// barcode, add-on included, belongs to exactly one issue on file, the request
// is that issue: scripts/generateRequestedGap.js links it, tells the member
// and puts the book in their library with their photo on their own copy, the
// same as resolving it by hand from /admin/review.
//
// Only a full read counts. The 12-digit main code is shared by a whole run,
// and the 2-digit add-on on older newsstand books repeats (07148602457605 is
// ASM #300 and ASM #51 from 2003), so both stay with a person. Checked against
// the 29 photo requests resolved by hand up to 2026-12-03: 7 resolved, every
// one the issue picked by hand, none wrong.
//
// Relative imports only: a Node script uses this.

import { normalizeUpc, parseUpc } from "./printings.js";
import { normalizeTitle } from "./coverMatch.js";

// The catalog key for a read, or null when it can't name one issue.
// gcd_issue_details.barcode and issue_printings.upc store a UPC-A plus its
// 5-digit add-on as 17 digits, so an EAN-13 read of the same code loses its
// leading zero first (normalizeUpc).
export function fullBarcode(value) {
  const parsed = parseUpc(value);
  if (!parsed?.hasSupplement || parsed.supplement.length !== 5) return null;
  return parsed.digits;
}

// The best of several reads of one photo: the first full read, else nothing.
export function bestBarcode(reads = []) {
  for (const read of reads) {
    const code = fullBarcode(normalizeUpc(read));
    if (code) return code;
  }
  return null;
}

const FILLER = new Set(["the", "a", "an", "and", "of", "vol", "volume", "comic", "comics", "book", "free", "day", "fcbd", "edition", "special", "issue"]);

function titleWords(title) {
  return new Set(normalizeTitle(title).split(/\s+/).filter((word) => word.length >= 3 && !FILLER.has(word) && !/^\d+$/.test(word)));
}

// A sanity check, not the match: the barcode names the book, this only stops
// a misread or a mislabelled GCD barcode from filing a request under an
// unrelated title. One shared distinctive word is enough ("Heroes Return: The
// Invincible Iron Man" vs "Iron Man"; "Hellboy (Free Comic Book Day) /
// Stranger Things" vs "Free Comic Book Day 2024: General [Hellboy / ...]").
export function titlesAgree(requestTitle, seriesName) {
  const asked = titleWords(requestTitle);
  if (!asked.size) return false;
  for (const word of titleWords(seriesName)) if (asked.has(word)) return true;
  return false;
}

// hits: catalog rows for the barcode, [{ gcd_issue_id, series_name }].
// Returns { gcdIssueId } or { reason } saying why a person must decide.
export function pickBarcodeIssue(request, hits = []) {
  const ids = [...new Set(hits.map((hit) => Number(hit.gcd_issue_id)).filter(Number.isInteger))];
  if (!ids.length) return { reason: "not_on_file" };
  if (ids.length > 1) return { reason: "shared_barcode" };
  const hit = hits.find((row) => Number(row.gcd_issue_id) === ids[0]);
  if (!titlesAgree(request?.title, hit?.series_name)) return { reason: "title_disagrees" };
  return { gcdIssueId: ids[0] };
}

// Requests made with the book in hand go in the library; a typed request
// ("search", "no_results", "direct") might be a book the member wants, so it
// is only linked.
export function addsToLibrary(request) {
  return request?.source === "scan" || request?.source === "barcode";
}
