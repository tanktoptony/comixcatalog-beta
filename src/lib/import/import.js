import { publisherMatches } from "../csvImport/matchRow.js";

export const IMPORT_FIELDS = [
  "series", "issue", "full_title", "publisher", "year", "series_year", "variant", "grade", "slab_company",
  "cert", "price_paid", "notes", "quantity", "status", "in_collection", "in_wishlist",
];

const SYNONYMS = {
  series: ["series", "series title", "title", "series name", "comic title"],
  issue: ["issue", "issue #", "issue number", "number", "no."],
  full_title: ["full title", "comic", "comic name"],
  publisher: ["publisher"],
  year: ["year", "release date", "cover date", "publication date", "release year"],
  series_year: ["series year", "volume year", "series start year", "volume start year"],
  variant: ["variant description", "variant label", "variant", "cover"],
  grade: ["grade", "grade numeric", "condition", "cgc grade"],
  slab_company: ["slab company", "grading company", "graded by", "slab"],
  cert: ["slab cert number", "slab certification number", "cert", "cert #", "certification number"],
  price_paid: ["purchase price", "price paid", "paid", "cost"],
  notes: ["notes"],
  quantity: ["quantity", "qty", "copies", "count"],
  status: ["list", "status", "collection status"],
  in_collection: ["in collection", "collection", "in my collection", "my collection", "owned"],
  in_wishlist: ["in wishlist", "in wish list", "on wishlist", "on wish list", "wishlist", "wanted", "want list"],
};

export function normalizeHeader(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const FIELD_BY_HEADER = new Map(
  Object.entries(SYNONYMS).flatMap(([field, names]) => names.map((name) => [normalizeHeader(name), field]))
);

// One column per field, the closest name winning. With both "Title" and
// "Series" in a file, "Title" is often the story title, and letting the last
// column win sent every row looking for a series called "The Final Night".
export function autoMapHeaders(headers = []) {
  const mapping = Object.fromEntries(headers.map((header) => [header, FIELD_BY_HEADER.get(normalizeHeader(header)) ?? ""]));
  const rank = (header) => SYNONYMS[mapping[header]].map(normalizeHeader).indexOf(normalizeHeader(header));
  const best = new Map();
  for (const header of headers) {
    if (!mapping[header]) continue;
    const held = best.get(mapping[header]);
    if (held == null || rank(header) < rank(held)) best.set(mapping[header], header);
  }
  for (const header of headers) if (mapping[header] && best.get(mapping[header]) !== header) mapping[header] = "";
  return mapping;
}

// League of Comic Geeks has no issue number column. The book is one cell,
// "Batman #125 Cover B Mattina Variant", and the Series column beside it can
// say just "Batman" for "Batman Annual #1", so this cell is the one to trust.
// A title with no "#" (a trade, "Saga Vol. 1 TP") returns null: reading that
// as Saga #1 would file a single issue the collector does not own.
export function splitFullTitle(raw) {
  const match = String(raw ?? "").trim().match(/^(.*?\S)\s*#\s*([^\s,;:]+)[,;:]?(?:\s+(.*))?$/);
  if (!match || !/\d|^[a-z]$|[½¼¾]/i.test(match[2])) return null;
  const variant = String(match[3] ?? "").replace(/^\(?of\s+\d+\)?\s*/i, "").trim();
  return { series: match[1].trim(), issue: match[2], variant: variant || null };
}

// League doesn't publish its column names, so a column is also recognised by
// what it holds: most of its values read as a whole book.
function holdsFullTitles(key, rows) {
  const values = rows.map((row) => row[key]).filter((value) => String(value ?? "").trim()).slice(0, 200);
  return values.length > 0 && values.filter(splitFullTitle).length / values.length >= 0.5;
}

export function autoMapColumns(headers = [], rows = []) {
  const mapping = autoMapHeaders(headers);
  if (!Object.values(mapping).includes("full_title")) {
    const fullTitle = headers.find((header) => holdsFullTitles(header, rows));
    if (fullTitle) mapping[fullTitle] = "full_title";
  }
  // Only a yes/no column is a list flag. A blank "Collection" column would read
  // as "not in the collection" and leave every row out, and one holding a
  // collection's name ("Main") says nothing about owning the book.
  for (const header of headers) {
    if (!["in_collection", "in_wishlist"].includes(mapping[header])) continue;
    const values = rows.map((row) => String(row[header] ?? "").trim()).filter(Boolean);
    if (!values.length || !values.every((value) => /^(\d+(\.0+)?|y|yes|n|no|t|true|f|false|x|-|none)$/i.test(value))) mapping[header] = "";
  }
  return mapping;
}

function cellText(cell) {
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? "" : cell.toISOString().slice(0, 10);
  return String(cell ?? "").trim();
}

// Rows of cells, from a CSV or a worksheet, into headers and row objects. The
// header is the first row naming at least two known columns, because a
// spreadsheet can carry a title line above it. A first row that is already a
// book means no header at all, and the columns get plain names.
export function tableFromGrid(grid = []) {
  const cells = grid.map((row) => row.map(cellText)).filter((row) => row.some(Boolean));
  if (!cells.length) return { headers: [], rows: [] };
  const width = Math.max(...cells.map((row) => row.length));
  const named = cells.slice(0, 10).findIndex((row) => Object.values(autoMapHeaders(row.filter(Boolean))).filter(Boolean).length >= 2);
  const headerless = named < 0 && cells[0].some(splitFullTitle);
  const start = Math.max(named, 0);
  const seen = new Map();
  const headers = Array.from({ length: width }, (_, column) => {
    const name = (!headerless && cells[start][column]) || `Column ${column + 1}`;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count > 1 ? `${name} (${count})` : name;
  });
  const body = cells.slice(headerless ? 0 : start + 1);
  return { headers, rows: body.map((row) => Object.fromEntries(headers.map((header, column) => [header, row[column] ?? ""]))) };
}

export function parseYear(value) {
  const match = String(value ?? "").match(/(?:^|\D)((?:18|19|20|21)\d{2})(?:\D|$)/);
  return match ? Number(match[1]) : null;
}

export function parseGrade(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/(?:^|\s)(10(?:\.0)?|[0-9](?:\.\d)?)(?:\s|$)/);
  if (match) {
    const numeric = Number(match[1]);
    if (numeric >= 0.5 && numeric <= 10) return { numeric, condition: null };
  }
  return { numeric: null, condition: text || null };
}

export function parsePrice(value) {
  const text = String(value ?? "").trim().replace(/[$,]/g, "");
  if (!text || !/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const price = Number(text);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

export function clampQuantity(value) {
  const quantity = Math.floor(Number(value));
  return Number.isFinite(quantity) ? Math.min(20, Math.max(1, quantity)) : 1;
}

// Owned copies for one commit batch. Copies are counted across the batch,
// not per row: CLZ lists each copy on its own row (ASM #300 as a CGC 9.8
// and again as a raw 6.0), so two rows for one issue are two copies. The
// first N slots of an issue map onto the N copies already in the library,
// which keeps a re-import of the same file from adding anything.
// existing: Map(issueId -> { count, maxCopy }) read before this batch.
export function planOwnedCopies(rows, existing = new Map()) {
  const slots = new Map();
  const inserts = [];
  const outcomes = [];
  for (const row of rows) {
    const issueId = Number(row.gcd_issue_id);
    const { count = 0, maxCopy = 0 } = existing.get(issueId) ?? {};
    let added = 0;
    for (let n = 0; n < clampQuantity(row.quantity); n += 1) {
      const slot = slots.get(issueId) ?? 0;
      slots.set(issueId, slot + 1);
      if (slot < count) continue;
      inserts.push({ row, copy_number: maxCopy + (slot - count) + 1 });
      added += 1;
    }
    outcomes.push(added ? { i: row.i, outcome: "imported", inserted: added } : { i: row.i, outcome: "skipped_existing" });
  }
  return { inserts, outcomes };
}

// Splits like splitBatches, but rows that share a key stay in one batch so
// planOwnedCopies sees every copy of an issue together. A group bigger than
// a batch is cut at the batch size (nobody owns 200 copies of one issue).
export function splitBatchesBy(rows, keyOf, size = 200) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const batches = [];
  let current = [];
  for (const group of groups.values()) {
    const rowsForKey = group.slice(0, size);
    if (current.length + rowsForKey.length > size) { batches.push(current); current = []; }
    current.push(...rowsForKey);
  }
  if (current.length) batches.push(current);
  return batches;
}

// "X-Men (1991)", "Amazing Spider-Man (1963 - 1998)", "Amazing Spider-Man,
// The", "Saga, Vol. 2": the title the catalog knows, plus the series start
// year when the export carries one. A start year separates Rai (1992) from
// Rai (2014) far better than an issue's cover year.
export function splitSeriesTitle(raw) {
  let title = String(raw ?? "").trim();
  let seriesYear = null;
  const years = title.match(/\s*\(((?:18|19|20)\d{2})(?:\s*[-–]\s*(?:(?:18|19|20)\d{2}|present|now)?)?\)\s*$/i);
  if (years) {
    seriesYear = Number(years[1]);
    title = title.slice(0, years.index).trim();
  }
  // "Daredevil, Vol. 2" and "Eternals (Vol. 3)": the volume number names
  // nothing in the catalog, which goes by start year. "Fantastic Four, Vol. 1
  // Annual" is GCD's "Fantastic Four Annual".
  title = title.replace(/\s*\(\s*vol(?:ume|\.)?\s*\d+\s*\)$/i, "")
    .replace(/,?\s+vol(?:ume|\.)?\s*\d+(\s+annual)?$/i, (_, annual) => (annual ? " Annual" : "")).trim();
  const article = title.match(/^(.*),\s*(the|a|an)$/i);
  if (article) title = `${article[2][0].toUpperCase()}${article[2].slice(1).toLowerCase()} ${article[1]}`;
  return { title, seriesYear };
}

export function wishlistFromFilename(filename) {
  return /(?:wish|want)/i.test(String(filename ?? ""));
}

export function statusFromValue(value, fallback = "owned") {
  const normalized = normalizeHeader(value);
  if (!normalized) return fallback;
  return /wish|wanted|wantlist/.test(normalized) ? "wishlist" : "owned";
}

const SKIPPED_STATUSES = new Set(["sold", "notincollection", "notowned", "traded", "gone"]);

// A workbook can hold several sheets. The biggest is the collection, and the
// page names it so anything left behind is not silently lost.
export function pickSheet(sheets = []) {
  const size = (sheet) => (sheet.data ?? []).filter((row) => row.some((cell) => cell != null && cell !== "")).length;
  const filled = sheets.filter((sheet) => size(sheet) > 0);
  const best = filled.reduce((held, sheet) => (!held || size(sheet) > size(held) ? sheet : held), null);
  return { sheet: best, others: filled.filter((sheet) => sheet !== best).map((sheet) => sheet.sheet) };
}

function flagOn(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return Boolean(text) && !/^(0|0\.0+|no|n|false|f|-|none)$/.test(text);
}

// League's export puts collection, wish list and read list books in one file.
// Returns "owned", "wishlist", "skip" for a book on neither (read list only:
// reading a comic is not owning it), or null when the file doesn't say.
export function listFromRow(row) {
  if (flagOn(row.in_collection)) return "owned";
  if (flagOn(row.in_wishlist)) return "wishlist";
  if (row.in_collection !== undefined) return "skip";
  if (SKIPPED_STATUSES.has(normalizeHeader(row.status))) return "skip";
  if (/^read(list)?$/.test(normalizeHeader(row.status))) return "skip";
  return null;
}

// One raw row into what the resolver and commit read. A title like
// "X-Men (1991)" carries the series start year, which names the volume. The
// year column is the issue's own cover or release year; the resolver uses it
// to choose among the volumes that have the issue number.
export function mapRow(raw, i, mapping) {
  const row = { i };
  for (const [header, field] of Object.entries(mapping)) if (field) row[field] = raw[header];
  // A real issue column means the file already separates the two.
  const parsed = String(row.issue ?? "").trim() ? null : splitFullTitle(row.full_title);
  const named = splitSeriesTitle(parsed?.series ?? (row.series || row.full_title));
  const column = splitSeriesTitle(row.series);
  row.series = named.title;
  row.series_year = named.seriesYear ?? (normalizeHeader(column.title) === normalizeHeader(named.title) ? column.seriesYear : null)
    ?? parseYear(row.series_year);
  row.issue = String(row.issue ?? "").trim() || parsed?.issue;
  row.variant = row.variant || parsed?.variant || undefined;
  row.issue_year = parseYear(row.year);
  row.year = row.series_year ?? row.issue_year;
  const list = listFromRow(row);
  if (list === "skip") row.skip = true;
  else if (list) row.status = list;
  return row;
}

export function splitBatches(rows, size = 200) {
  const batches = [];
  for (let index = 0; index < rows.length; index += size) batches.push(rows.slice(index, index + size));
  return batches;
}

export async function runSequentialBatches(rows, worker, size = 200) {
  const merged = [];
  for (const batch of splitBatches(rows, size)) merged.push(...(await worker(batch)));
  return merged.sort((a, b) => a.i - b.i);
}

// Among the volumes that have an issue number: US editions over foreign ones
// (GCD files Saga's French, Spanish and Finnish books as "Image Comics"
// series too), then the issue's own cover year (a year either side, for
// off-by-one dating), then the publisher. Every holder still tied is
// returned, so a single result is a confident match and more than one means
// the collector picks.
export function narrowHolders(holders, { issueYear, publisher } = {}) {
  let pool = holders;
  if (pool.length > 1) {
    const us = pool.filter((holder) => holder.series?.us_market === true);
    if (us.length) pool = us;
  }
  const year = Number(issueYear);
  if (pool.length > 1 && Number.isFinite(year) && year > 1800) {
    const byYear = pool.filter((holder) => {
      const coverYear = Number(String(holder.issue?.key_date ?? "").slice(0, 4));
      return coverYear > 1800 && Math.abs(coverYear - year) <= 1;
    });
    if (byYear.length) pool = byYear;
  }
  if (pool.length > 1 && publisher) {
    const byPublisher = pool.filter((holder) => publisherMatches(holder.series?.resolved_publisher_cached, publisher));
    if (byPublisher.length) pool = byPublisher;
  }
  if (pool.length > 1) {
    const comics = pool.filter((holder) => holder.format == null || holder.format === "Comic");
    const collected = pool.filter((holder) => ["Hardcover", "Trade paperback", "Collected edition"].includes(holder.format));
    if (comics.length && collected.length) pool = comics;
  }
  return pool;
}

// GCD keeps a few renamed legacy runs under their original series title.
// Keep this deliberately small: aliases only apply across known issue ranges.
export function legacySeriesAlias(title, issueNumber) {
  const key = normalizeHeader(title);
  const issue = Number(String(issueNumber ?? "").trim().replace(/^#+\s*/, ""));
  if (!Number.isInteger(issue)) return null;
  if (key === "uncannyxmen" && issue < 142) return "The X-Men";
  if (key === "thor" && issue >= 83 && issue <= 125) return "Journey into Mystery";
  return null;
}

// Other spellings of a title worth looking up. GCD writes crossover titles
// both ways ("Fantastic Four vs. X-Men" 1987, "Fantastic Four versus the
// X-Men" 1990), and collectors write them either way too.
export function titleSpellings(title) {
  const text = String(title ?? "").trim();
  const versus = /\b(?:versus|vs\.?)\s+(?:the\s+)?/i;
  if (!versus.test(text)) return [text];
  return [...new Set([text, ...["versus the ", "versus ", "vs. the ", "vs. "].map((word) => text.replace(versus, word))])];
}

// A "The" inside a title, after a colon, comma or dash: exports write "Ben
// Reilly: The Scarlet Spider" where GCD has "Ben Reilly: Scarlet Spider"
// (mr_o_bil's file, Dec 2026). Null when there is none to drop.
export function innerTheDropped(title) {
  const text = String(title ?? "").trim();
  const dropped = text.replace(/([:,\-–—/]\s*)the\s+/gi, "$1");
  return dropped !== text ? dropped : null;
}

// Some apps name the publisher after the title: "Transformers (Marvel)",
// "Dreadstar (First Comics)", "Star Wars, Vol. 1 (Marvel)". The title
// without it, cleaned like any other (volume number, trailing ", The"), is
// only tried when the full name finds nothing. A year or volume in brackets
// is splitSeriesTitle's job.
export function publisherNameDropped(title) {
  const text = String(title ?? "").trim();
  const match = text.match(/^(.*\S)\s*\(([^()]*)\)$/);
  if (!match || !/[a-z]/i.test(match[2]) || /^\s*(?:vol|(?:18|19|20)\d{2})/i.test(match[2])) return null;
  const dropped = splitSeriesTitle(match[1]).title;
  return dropped && dropped !== text ? dropped : null;
}

// The indicia name written in full: "Peter Parker, The Spectacular
// Spider-Man" is GCD's "The Spectacular Spider-Man". Only tried when the
// full name finds nothing. A trailing ", The" is splitSeriesTitle's job.
export function commaTheAlias(title) {
  const match = String(title ?? "").trim().match(/^(.*\S),\s+the\s+(\S.*)$/i);
  return match && /[a-z]/i.test(match[2]) ? `The ${match[2]}` : null;
}

// "½" is how some apps write GCD's "1/2" issues (Ghost Rider 2001, The Maxx).
const FRACTION_ISSUES = { "½": "1/2", "¼": "1/4", "¾": "3/4" };
export function importIssueNumber(value) {
  const text = String(value ?? "").trim().replace(/^#+\s*/, "");
  return FRACTION_ISSUES[text] ?? text;
}

// Giveaway books: exports name them by the event ("Free Comic Book Day 2024:
// Tons of Strange", "Comics Giveaway Day 2026: Armageddon / X-Men") while
// GCD puts the event anywhere or nowhere ("Tons of Strange: Free Comic Book
// Day 2024", "Armageddon / X-Men CGD 2026"). Returns the event year and the
// words that name the book, or null for any other title.
const GIVEAWAY_EVENT = "free comic book day|fcbd|comics? giveaway day|cgd|halloween comic ?fest|hcf|superman day|batman day";
const GIVEAWAY_TITLE = new RegExp(`^(${GIVEAWAY_EVENT})\\s*((?:19|20)\\d{2})\\s*[:\\-–—]\\s*(.+)$`, "i");
const GIVEAWAY_FILLER = new Set(["the", "of", "and", "an", "in", "on", "for", "to", "with", "special", "edition", "issue", "comic", "comics", "free", "day"]);
function giveawayWords(text) {
  return [...new Set(String(text ?? "").normalize("NFKD").toLowerCase().replace(new RegExp(`\\b(?:${GIVEAWAY_EVENT})\\b`, "gi"), " ")
    .replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/)
    .filter((word) => word.length > 1 && !/^\d+$/.test(word) && !GIVEAWAY_FILLER.has(word)))];
}
export function giveawayTitle(title) {
  const match = String(title ?? "").trim().match(GIVEAWAY_TITLE);
  if (!match) return null;
  const words = giveawayWords(match[3]).slice(0, 6);
  return words.length ? { event: giveawayEvent(match[1]), year: Number(match[2]), words } : null;
}

// Which event a name carries, or null. Free Comic Book Day and Comics
// Giveaway Day count as one event (GCD files 2026's books under both); a
// Halloween ComicFest book is never the answer for a Free Comic Book Day row.
// GCD names an event's books with the event somewhere in the series name, so
// a same-year book that merely shares the words (a German "Uncanny Avengers"
// from 2023) is not the giveaway.
export function giveawayEvent(text) {
  const value = String(text ?? "").toLowerCase().replace(/comicfest/g, "comic fest");
  if (/\b(?:free comic book day|fcbd|comics? giveaway day|cgd)\b|giveaway/.test(value)) return "fcbd";
  if (/\b(?:halloween comic fest|hcf)\b/.test(value)) return "hcf";
  if (/\bsuperman day\b/.test(value)) return "superman-day";
  if (/\bbatman day\b/.test(value)) return "batman-day";
  return null;
}
export const GIVEAWAY_NAME_PATTERNS = ["%free comic book day%", "%fcbd%", "%cgd%", "%giveaway%", "%halloween comic%fest%", "%hcf%", "%superman day%", "%batman day%"];

// Of the event's books that carry every requested word, the ones whose own
// words are exactly the requested ones, else the ones with no word beyond
// them: "Superman Day 2026: Superman" is "Superman 1 Superman Day Special
// Edition", not "DC Finest Presents Superman: Time and Time Again Superman
// Day Special Edition".
export function closestGiveaways(seriesList, words) {
  const wanted = new Set(words);
  const fit = (series) => {
    const own = giveawayWords(series.title);
    if (!own.every((word) => wanted.has(word))) return 0;
    return own.length === wanted.size ? 2 : 1;
  };
  for (const level of [2, 1]) {
    const kept = seriesList.filter((series) => fit(series) === level);
    if (kept.length) return kept;
  }
  return seriesList;
}

// What a volume is, from GCD's series format fields, so a pick list can tell
// "Saga (2012) · Image Comics" the comic from the trade paperback of the same
// name and year. Null when GCD doesn't say.
export function seriesFormatLabel(format) {
  const binding = String(format?.binding ?? "").toLowerCase();
  const publishing = String(format?.publishing_format ?? "").toLowerCase();
  if (/hard ?cover/.test(binding)) return "Hardcover";
  if (/trade paperback|\btpb\b/.test(binding)) return "Trade paperback";
  if (/saddle/.test(binding) || format?.publication_type === "magazine") return "Comic";
  if (/collected/.test(publishing)) return "Collected edition";
  return null;
}

// Exports often write the number as "#1"; shown as is, that read "##1".
// Some exports put the cover letter on the issue number: "01A", "300B",
// "4-C" (comicbob69's 43,000-book file, Dec 2026). The catalog numbers the
// issue "1", so every such row came back not found. Only a number followed by
// one letter counts. The resolver tries the number as written first, so a
// catalog issue really numbered "1A" still wins; only a miss is retried
// without the letter. Cover A is the regular cover; any other letter is kept
// as the copy's variant ("Cover B").
export function splitCoverLetter(issueNumber) {
  const match = String(issueNumber ?? "").trim().replace(/^#+\s*/, "").match(/^(\d+(?:\.\d+)?)[\s-]?([a-z])$/i);
  if (!match) return null;
  const letter = match[2].toUpperCase();
  return { issue: match[1], letter, variant: letter === "A" ? null : `Cover ${letter}` };
}

// The rows worth a second pass: not found as written, and carrying a cover
// letter. Each goes back with the bare number.
export function coverLetterRetries(rows, results) {
  const byIndex = new Map(rows.map((row) => [row.i, row]));
  return results.filter((result) => result.result === "not_found").flatMap((result) => {
    const row = byIndex.get(result.i);
    const split = row && splitCoverLetter(row.issue);
    return split ? [{ row: { ...row, issue: split.issue }, split }] : [];
  });
}

// A second-pass match or pick replaces the miss; anything else keeps the
// first answer. A letter past A rides along as the copy's variant.
export function mergeCoverLetterResults(results, retries, again) {
  const splitByIndex = new Map(retries.map(({ row, split }) => [row.i, split]));
  const retried = new Map(again.filter((result) => result.result === "matched" || result.result === "pick").map((result) => [result.i, result]));
  return results.map((result) => {
    const found = retried.get(result.i);
    if (!found) return result;
    const { variant } = splitByIndex.get(result.i);
    if (!variant) return found;
    return { ...found, variant, ...(found.label ? { label: `${found.label} · ${variant}` } : {}) };
  });
}

export function shownNumber(issueNumber) {
  return String(issueNumber ?? "").trim().replace(/^#+\s*/, "");
}

// The grade editor and the rest of the site store a raw (unslabbed) grade as
// a condition name ("Near Mint"); grade_numeric is read as a slab grade. So a
// raw book imported as "9.4" or "NM" is saved as "Near Mint". Saving the
// number on a raw book valued it as a slabbed copy, and saving the code "NM"
// showed as "Not set" in the editor, where one save would wipe it.
const RAW_CONDITION_NAMES = { M: "Mint", NM: "Near Mint", VF: "Very Fine", FN: "Fine", VG: "Very Good", GD: "Good", FA: "Fair", PR: "Poor" };

export function rawConditionName(code) {
  return RAW_CONDITION_NAMES[String(code ?? "").toUpperCase()] ?? null;
}

// The standard 10-point scale's named bands.
export function rawConditionFromNumber(value) {
  const grade = Number(value);
  if (!Number.isFinite(grade) || grade <= 0 || grade > 10) return null;
  if (grade >= 9.9) return "Mint";
  if (grade >= 9.2) return "Near Mint";
  if (grade >= 7.5) return "Very Fine";
  if (grade >= 5.5) return "Fine";
  if (grade >= 3.5) return "Very Good";
  if (grade >= 1.8) return "Good";
  if (grade >= 1.0) return "Fair";
  return "Poor";
}

// Some files have no grading-company column and carry the slab in the cert
// or notes column instead ("cgc cert: 3703146004", "21-4535701-094"). A
// graded number with one of those is a slab, not a raw book. Returns
// { company, cert } or null. CGC certs are 10 digits; CBCS certs read
// NN-NNNNNNN-NNN.
export function inferSlab(...texts) {
  const text = texts.map((value) => String(value ?? "")).join(" ");
  const named = text.match(/\b(cgc|cbcs|pgx)\b/i)?.[1]?.toUpperCase() ?? null;
  const cbcs = text.match(/\b\d{2}-[0-9A-Z]{7}-\d{3}\b/i)?.[0] ?? null;
  const cgc = text.match(/\b\d{10}\b/)?.[0] ?? null;
  if (named) return { company: named, cert: named === "CBCS" ? cbcs ?? cgc : cgc ?? cbcs };
  if (cbcs) return { company: "CBCS", cert: cbcs };
  if (cgc) return { company: "CGC", cert: cgc };
  return null;
}

// What to tell the collector when an importer request comes back as something
// other than JSON. A timeout or crash makes Vercel answer with a plain-text
// page, and the importer used to call response.json() on it, so the member saw
// a bare "JSON.parse: unexpected character" (League of Comic Geeks import,
// reported 2026-11-23).
export function nonJsonReplyMessage(status, text = "") {
  const body = String(text ?? "");
  if (status === 504 || /TIMEOUT/i.test(body)) return "This batch took too long to process.";
  if (status === 413 || /PAYLOAD_TOO_LARGE|entity too large/i.test(body)) return "This batch was too large to send.";
  if (status === 429) return "Too many requests in a row. Wait a minute, then retry.";
  return `The server had a problem (error ${status || "unknown"}).`;
}

// Read a reply as JSON, or throw an Error carrying nonJsonReplyMessage().
export async function readImportReply(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(nonJsonReplyMessage(response.status, text));
  }
}
