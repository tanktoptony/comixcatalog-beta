import { baseIssueNumber, compareIssueNumbers } from "./coverMatch.js";

export function makeLibraryKey(item) {
  if (item?.gcd_issue_id != null) return `gcd-${item.gcd_issue_id}`;
  if (item?.comic_id != null) return String(item.comic_id);
  return null;
}

export function buildLibraryItems(collections, comicIndex, tab) {
  return collections.flatMap((item) => {
    const inTab = tab === "owned"
      ? item.status === "owned" || item.status === "for_sale"
      : item.status === tab;
    if (!inTab) return [];
    const libraryKey = makeLibraryKey(item);
    if (!libraryKey) return [];
    const hydratedComic = comicIndex[libraryKey];
    const comic = hydratedComic ?? {
      id: libraryKey, title: "…", issueNumber: "", year: null,
      publisher: "Unknown Publisher", rawPublisher: "Unknown Publisher",
      cover: "/fallback-cover.png",
    };
    return [{ ...item, libraryKey, hydrated: Boolean(hydratedComic), comic }];
  });
}

export function groupLibraryRows(items) {
  const groups = new Map();
  for (const item of items) {
    const comic = item.comic ?? {};
    const title = comic.title || "Untitled";
    const key = item.hydrated
      ? (comic.seriesGcdId != null ? `s:${comic.seriesGcdId}` : title)
      : `unhydrated:${item.libraryKey}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, title, seriesGcdId: comic.seriesGcdId ?? null, seriesId: null, years: new Set(), publisher: comic.publisher, cover: null, items: [] };
      groups.set(key, group);
    }
    if (comic.year) group.years.add(Number(comic.year));
    if (!group.seriesId && comic.seriesId) group.seriesId = comic.seriesId;
    group.items.push(item);
    if (!group.cover) group.cover = comic.cover || null;
  }
  return [...groups.values()];
}

export function formatRanges(items) {
  const nums = [], extras = [];
  for (const item of items ?? []) {
    const raw = String(item?.comic?.issueNumber ?? item?.issueNumber ?? "").trim();
    if (!raw) continue;
    const match = raw.match(/^-?\d+(\.\d+)?/);
    if (match) nums.push(Number(match[0]));
    else extras.push(raw);
  }
  nums.sort((a, b) => a - b);
  const ranges = [];
  let start = null;
  let previous = null;
  for (const number of nums) {
    if (start === null) {
      start = number;
      previous = number;
    } else if (number === previous + 1) {
      previous = number;
    } else {
      ranges.push(start === previous ? `#${start}` : `#${start}-${previous}`);
      start = number;
      previous = number;
    }
  }
  if (start !== null) ranges.push(start === previous ? `#${start}` : `#${start}-${previous}`);
  return [...ranges, ...extras.map((value) => `#${value}`)].join(", ");
}

export function orderLibraryGroups(groups, sort = "title-asc", valueFor = () => 0) {
  const direction = sort === "title-desc" ? -1 : 1;
  const best = (group) => {
    if (sort === "year-asc") return Math.min(...group.items.map((item) => Number(item.comic?.year) || Infinity));
    if (sort === "year-desc") return Math.max(...group.items.map((item) => Number(item.comic?.year) || 0));
    if (sort === "value-desc") return Math.max(...group.items.map(valueFor));
    if (sort === "added-desc") return Math.max(...group.items.map((item) => Date.parse(item.created_at) || 0));
    return 0;
  };
  return [...groups].sort((a, b) => {
    if (sort === "title-asc" || sort === "title-desc") return direction * titleKey(a.title).localeCompare(titleKey(b.title));
    const delta = best(a) - best(b);
    return (sort === "year-asc" ? delta : -delta) || titleKey(a.title).localeCompare(titleKey(b.title));
  });
}

function titleKey(value) {
  return String(value || "").replace(/^the\s+/i, "").toLowerCase();
}

export function endOfRowIndex(index, columnCount, total) {
  const columns = Math.max(1, Number(columnCount) || 1);
  const count = Math.max(0, Number(total) || 0);
  if (index < 0 || index >= count) return -1;
  return Math.min(count - 1, Math.floor(index / columns) * columns + columns - 1);
}

export function firstVisibleLetter(title) {
  const value = String(title || "").trim().replace(/^the\s+/i, "");
  return /^[a-z]/i.test(value) ? value[0].toUpperCase() : "#";
}

// Series tiles truncate at two lines, so five "The Amazing Spider-Man: ..."
// runs all read "The Amazing Spider-Man..." (Tony, Dec 28, 2026). When the
// part before a title's first colon is also the start of another title in
// view, the tile shows only what comes after it; the full name stays in the
// tile's tooltip and the open panel. Returns Map(full title -> short title).
export function shortSeriesTitles(titles) {
  const list = [...new Set((titles ?? []).map((title) => String(title || "")).filter(Boolean))];
  const short = new Map();
  for (const title of list) {
    const cut = title.indexOf(": ");
    if (cut <= 0) continue;
    const prefix = title.slice(0, cut);
    const rest = title.slice(cut + 2).trim();
    if (!rest) continue;
    const shared = list.some((other) => other !== title && (other === prefix || other.startsWith(`${prefix}:`)));
    if (shared) short.set(title, rest);
  }
  return short;
}

// Up to this many issues, an open series shows its whole run with the missing
// numbers as faded tiles; a longer run shows only the gaps between the lowest
// and highest number owned, so a 900-issue run with 5 books doesn't draw 895.
export const RUN_SHOW_ALL = 60;
export const MISSING_TILE_CAP = 60;

// The open series panel in run order: the member's books plus the issues they
// don't have. `run` is /api/series/<id>/run's issues ([{ id, n, year, cover }],
// one per number). `alsoOwned` are the member's other books in the series that
// a filter (search, box, grade) is hiding: they never show as missing. Returns { entries: [{ kind: "owned", item } | { kind:
// "missing", issue }], missingTotal, missingHidden }.
export function runWithGaps(run, items, { showAll = RUN_SHOW_ALL, cap = MISSING_TILE_CAP, alsoOwned = [] } = {}) {
  const owned = [...(items ?? [])];
  const ownedNumber = (item) => String(item?.comic?.issueNumber ?? "");
  const ownedBases = new Set([...owned, ...(alsoOwned ?? [])].map((item) => baseIssueNumber(ownedNumber(item))).filter((base) => base != null).map(Number));
  const seen = new Set();
  const missing = [];
  for (const issue of Array.isArray(run) ? run : []) {
    const base = baseIssueNumber(issue?.n);
    if (base == null) continue;
    const number = Number(base);
    if (ownedBases.has(number) || seen.has(number)) continue;
    seen.add(number);
    missing.push({ issue, number });
  }
  let shown = missing;
  if ((Array.isArray(run) ? run.length : 0) > showAll) {
    const numbers = [...ownedBases];
    if (!numbers.length) shown = [];
    else {
      const low = Math.min(...numbers);
      const high = Math.max(...numbers);
      shown = missing.filter(({ number }) => number > low && number < high);
    }
  }
  shown = shown.slice(0, Math.max(0, cap));
  const entries = [
    ...owned.map((item) => ({ kind: "owned", item, n: ownedNumber(item) })),
    ...shown.map(({ issue }) => ({ kind: "missing", issue, n: String(issue.n) })),
  ].sort((a, b) => compareIssueNumbers(a.n, b.n) || (a.kind === b.kind ? 0 : a.kind === "owned" ? -1 : 1));
  return {
    entries: entries.map(({ n, ...entry }) => entry),
    missingTotal: missing.length,
    missingHidden: missing.length - shown.length,
  };
}
