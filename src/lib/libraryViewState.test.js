import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LIBRARY_VIEW,
  libraryViewSearch,
  readLibraryView,
  scrollMemory,
  scrollToRestore,
  SCROLL_TTL_MS,
} from "./libraryViewState.js";

test("a plain /library is the default view", () => {
  assert.deepEqual(readLibraryView(new URLSearchParams("")), { ...DEFAULT_LIBRARY_VIEW });
});

test("sorting by oldest survives the round trip through the URL", () => {
  const search = libraryViewSearch("", { ...DEFAULT_LIBRARY_VIEW, sort: "year-asc", page: 3 });
  assert.equal(search, "?sort=year-asc&page=3");
  const back = readLibraryView(new URLSearchParams(search));
  assert.equal(back.sort, "year-asc");
  assert.equal(back.page, 3);
  assert.equal(back.tab, "owned");
});

test("every view field round trips", () => {
  const view = { tab: "wishlist", sort: "issue-desc", q: "x-men & friends", pub: "Marvel", box: "none", dec: "1980", grade: "slab", page: 2, open: "" };
  assert.deepEqual(readLibraryView(new URLSearchParams(libraryViewSearch("", view))), view);
});

test("box filters round trip and defaults stay out of the URL", () => {
  const id = "123e4567-e89b-12d3-a456-426614174000";
  assert.equal(readLibraryView(new URLSearchParams(libraryViewSearch("", { ...DEFAULT_LIBRARY_VIEW, box: id }))).box, id);
  assert.equal(readLibraryView(new URLSearchParams(libraryViewSearch("", { ...DEFAULT_LIBRARY_VIEW, box: "none" }))).box, "none");
  assert.equal(readLibraryView(new URLSearchParams("box=junk")).box, "all");
  assert.equal(libraryViewSearch("", DEFAULT_LIBRARY_VIEW), "");
});

test("defaults stay out of the URL", () => {
  assert.equal(libraryViewSearch("", DEFAULT_LIBRARY_VIEW), "");
  assert.equal(libraryViewSearch("?sort=year-asc&page=4", DEFAULT_LIBRARY_VIEW), "");
});

test("keys the library doesn't own are kept", () => {
  const search = libraryViewSearch("?added=a,b&view=public&completion=price", { sort: "year-desc" });
  const params = new URLSearchParams(search);
  assert.equal(params.get("added"), "a,b");
  assert.equal(params.get("view"), "public");
  assert.equal(params.get("completion"), "price");
  assert.equal(params.get("sort"), "year-desc");
});

test("open series key round trips through the URL", () => {
  const search = libraryViewSearch("", { ...DEFAULT_LIBRARY_VIEW, open: "s:123" });
  assert.equal(search, "?open=s%3A123");
  assert.equal(readLibraryView(new URLSearchParams(search)).open, "s:123");
});

test("junk in the URL falls back to the default", () => {
  const view = readLibraryView(new URLSearchParams("tab=nope&sort=price&page=-4&pub=%20"));
  assert.deepEqual(view, { ...DEFAULT_LIBRARY_VIEW });
  assert.equal(readLibraryView(new URLSearchParams("page=abc")).page, 1);
});

test("the footer's ?tab=wishlist deep link still works", () => {
  assert.equal(readLibraryView(new URLSearchParams("tab=wishlist")).tab, "wishlist");
});

test("scroll is restored only for the same view, and only recently", () => {
  const now = 1_000_000;
  const saved = scrollMemory("?sort=year-asc", 1840.6, now);
  assert.deepEqual(scrollToRestore(saved, "?sort=year-asc", now + 5000), { y: 1841, anchor: null });
  assert.equal(scrollToRestore(saved, "", now + 5000), null);
  assert.equal(scrollToRestore(saved, "?sort=year-asc", now + SCROLL_TTL_MS + 1), null);
  assert.equal(scrollToRestore(scrollMemory("", 0, now), "", now), null);
  assert.equal(scrollToRestore(null, "", now), null);
  assert.equal(scrollToRestore("junk", "", now), null);
});

test("the tapped link is remembered with its spot on screen", () => {
  const now = 2_000_000;
  const saved = scrollMemory("?sort=year-asc", 3300, now, { href: "/issue/gcd-1", top: 412.4 });
  assert.deepEqual(scrollToRestore(saved, "?sort=year-asc", now), { y: 3300, anchor: { href: "/issue/gcd-1", top: 412, nth: 0 } });
  // An offsite or junk anchor is dropped, the offset still restores.
  assert.equal(scrollMemory("", 10, now, { href: "https://evil.example", top: 1 }).anchor, undefined);
  assert.equal(scrollMemory("", 10, now, { href: "/x", top: NaN }).anchor, undefined);
  // At the top of the page with an anchor, the anchor alone is enough.
  assert.deepEqual(scrollToRestore(scrollMemory("", 0, now, { href: "/issue/gcd-2", top: 50, nth: 2 }), "", now), { y: 0, anchor: { href: "/issue/gcd-2", top: 50, nth: 2 } });
});

test("decade and grade filters round trip; junk falls back", () => {
  const search = libraryViewSearch("", { ...DEFAULT_LIBRARY_VIEW, dec: "1990", grade: "raw" });
  assert.equal(search, "?dec=1990&grade=raw");
  assert.equal(readLibraryView(new URLSearchParams("dec=none")).dec, "none");
  assert.equal(readLibraryView(new URLSearchParams("dec=1985")).dec, "all");
  assert.equal(readLibraryView(new URLSearchParams("dec=abc")).dec, "all");
  assert.equal(readLibraryView(new URLSearchParams("grade=cgc")).grade, "all");
});
