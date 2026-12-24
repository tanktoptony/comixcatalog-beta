// Where you are in your library (tab, sort, search, publisher, box, decade,
// grade, page) lives in
// the address bar, so Back from an issue page lands on the same view.
//
// Before Dec 17, 2026 all of it was component state: open a book, remove it
// from your collection, press Back, and the list was A to Z on page 1 again
// (mr_o_bil, sorting by oldest on a phone). Only the defaults are left out of
// the URL, so a plain /library link still opens the plain view.

export const LIBRARY_TABS = ["owned", "wishlist", "for_sale"];
export const LIBRARY_SORTS = ["title-asc", "title-desc", "value-desc", "year-desc", "year-asc", "added-desc", "issue-asc", "issue-desc"];
export const LIBRARY_GRADES = ["slab", "raw", "none"];
export const DEFAULT_LIBRARY_VIEW = Object.freeze({ tab: "owned", sort: "title-asc", q: "", pub: "all", box: "all", dec: "all", grade: "all", page: 1, open: "" });

// Keys this module owns. Every other query key (added, view, upgrade,
// completion) is left exactly as it was.
const KEYS = ["tab", "sort", "q", "pub", "box", "dec", "grade", "page", "open"];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function get(params, key) {
  if (!params) return null;
  if (typeof params.get === "function") return params.get(key);
  return params[key] ?? null;
}

// The view a URL asks for. Unknown values fall back to the default.
export function readLibraryView(params) {
  const tab = get(params, "tab");
  const sort = get(params, "sort");
  const q = get(params, "q");
  const pub = get(params, "pub");
  const box = get(params, "box");
  const dec = get(params, "dec");
  const grade = get(params, "grade");
  const page = Number.parseInt(get(params, "page") ?? "", 10);
  const open = get(params, "open");
  return {
    tab: LIBRARY_TABS.includes(tab) ? tab : DEFAULT_LIBRARY_VIEW.tab,
    sort: LIBRARY_SORTS.includes(sort) ? sort : DEFAULT_LIBRARY_VIEW.sort,
    q: typeof q === "string" ? q.slice(0, 200) : DEFAULT_LIBRARY_VIEW.q,
    pub: typeof pub === "string" && pub.trim() ? pub.slice(0, 200) : DEFAULT_LIBRARY_VIEW.pub,
    box: box === "none" || (typeof box === "string" && UUID_RE.test(box)) ? box : DEFAULT_LIBRARY_VIEW.box,
    dec: dec === "none" || (typeof dec === "string" && /^(18|19|20|21)\d0$/.test(dec)) ? dec : DEFAULT_LIBRARY_VIEW.dec,
    grade: LIBRARY_GRADES.includes(grade) ? grade : DEFAULT_LIBRARY_VIEW.grade,
    page: Number.isFinite(page) && page > 1 ? Math.min(page, 10000) : 1,
    open: typeof open === "string" ? open.slice(0, 200) : "",
  };
}

// The query string for a view, keeping every key this module doesn't own.
// Returns "" or "?a=b".
export function libraryViewSearch(currentSearch, view) {
  const params = new URLSearchParams(currentSearch || "");
  for (const key of KEYS) params.delete(key);
  const next = { ...DEFAULT_LIBRARY_VIEW, ...view };
  if (next.tab !== DEFAULT_LIBRARY_VIEW.tab) params.set("tab", next.tab);
  if (next.sort !== DEFAULT_LIBRARY_VIEW.sort) params.set("sort", next.sort);
  if (next.q) params.set("q", next.q);
  if (next.pub && next.pub !== DEFAULT_LIBRARY_VIEW.pub) params.set("pub", next.pub);
  if (next.box && next.box !== DEFAULT_LIBRARY_VIEW.box) params.set("box", next.box);
  if (next.dec && next.dec !== DEFAULT_LIBRARY_VIEW.dec) params.set("dec", next.dec);
  if (next.grade && next.grade !== DEFAULT_LIBRARY_VIEW.grade) params.set("grade", next.grade);
  if (Number(next.page) > 1) params.set("page", String(next.page));
  if (next.open) params.set("open", next.open);
  const out = params.toString();
  return out ? `?${out}` : "";
}

// Scroll memory for Back: when a member follows a link out of the library,
// remember the link they tapped and where it sat on screen. Coming back to
// the same view puts that link back in the same spot (falling back to the
// old scroll offset), once, within the time limit. Anchoring to the link
// matters: the value chart and stats above the list load after the list,
// so a bare scroll offset landed rows away from where the member was.
export const SCROLL_KEY = "cc:library-scroll";
export const SCROLL_TTL_MS = 30 * 60 * 1000;

export function scrollMemory(search, y, now = Date.now(), anchor = null) {
  const memory = { search: search || "", y: Math.max(0, Math.round(Number(y) || 0)), at: now };
  if (anchor && typeof anchor.href === "string" && anchor.href.startsWith("/") && Number.isFinite(anchor.top)) {
    memory.anchor = { href: anchor.href.slice(0, 300), top: Math.round(anchor.top), nth: Number.isInteger(anchor.nth) && anchor.nth > 0 ? anchor.nth : 0 };
  }
  return memory;
}

// What to restore for this view, or null: { y, anchor }.
export function scrollToRestore(saved, search, now = Date.now()) {
  if (!saved || typeof saved !== "object") return null;
  if ((saved.search || "") !== (search || "")) return null;
  if (!Number.isFinite(saved.at) || now - saved.at > SCROLL_TTL_MS || now < saved.at) return null;
  const y = Number.isFinite(saved.y) && saved.y > 0 ? saved.y : 0;
  const anchor = saved.anchor && typeof saved.anchor.href === "string" && Number.isFinite(saved.anchor.top) ? saved.anchor : null;
  if (!y && !anchor) return null;
  return { y, anchor };
}
