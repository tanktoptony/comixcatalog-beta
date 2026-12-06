// A Reddit report on 2026-10-13 exposed the gap: searching "Coheed"
// found nothing because the band's comics use The Amory Wars and related
// titles. Keep this small and hand-curated; these are search hints, not data.
export const SEARCH_ALIASES = {
  coheed: ["amorywars", "bagonlineadventures", "goodapolloimburningstariv"],
  coheedandcambria: ["amorywars", "bagonlineadventures", "goodapolloimburningstariv"],
  coheedcambria: ["amorywars", "bagonlineadventures", "goodapolloimburningstariv"],
};

export function aliasTermsFor(normalizedQ) {
  const query = String(normalizedQ ?? "");
  if (!query) return [];

  const terms = new Set();
  for (const [alias, aliasTerms] of Object.entries(SEARCH_ALIASES)) {
    if (query === alias || (query.length >= 5 && alias.startsWith(query))) {
      for (const term of aliasTerms) terms.add(term);
    }
  }
  return [...terms];
}

// Words collectors abbreviate that GCD usually spells out, and the other way
// round: a member searched "Dr. Fate" (2026-12-05), found nothing and filed
// a book request, because GCD names the series "Doctor Fate". The cover says
// "Dr. Fate". Both spellings are searched; see pickSpelling for ranking.
const WORD_SWAPS = { dr: "doctor", doctor: "dr", mr: "mister", mister: "mr" };

// Spaced, lowercase search words (normalizeSeriesSearchWords) -> the words
// as typed, plus the same words with every swappable word swapped.
export function wordSpellings(words) {
  const text = String(words ?? "").trim();
  if (!text) return [];
  const parts = text.split(" ");
  if (!parts.some((word) => WORD_SWAPS[word])) return [text];
  return [text, parts.map((word) => WORD_SWAPS[word] ?? word).join(" ")];
}

// Cache-key tag for a term whose results changed when spellings arrived
// (2026-12-06): stored entries for "dr fate" etc. predate the swap, so
// those terms get fresh keys instead of serving the old results once more.
export function spellingKeyTag(text) {
  const words = String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return wordSpellings(words).length > 1 ? "s" : "";
}

// Which spelling the results are really titled with, so ranking ("exact
// title first", "starts with the query") follows the catalog's spelling.
// Counts titles that start with each spelling; a tie keeps the typed one.
export function pickSpelling(spellings, titles, normalize) {
  if (!spellings?.length) return "";
  const keys = (titles ?? []).map((title) => normalize(title)).filter(Boolean);
  let best = spellings[0];
  let bestCount = -1;
  for (const spelling of spellings) {
    const key = normalize(spelling);
    const count = key ? keys.filter((title) => title.startsWith(key)).length : 0;
    if (count > bestCount) { best = spelling; bestCount = count; }
  }
  return best;
}
