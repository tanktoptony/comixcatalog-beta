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
      group = { key, title, seriesGcdId: comic.seriesGcdId ?? null, years: new Set(), publisher: comic.publisher, cover: null, items: [] };
      groups.set(key, group);
    }
    if (comic.year) group.years.add(Number(comic.year));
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
