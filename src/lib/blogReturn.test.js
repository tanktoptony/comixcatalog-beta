import test from "node:test";
import assert from "node:assert/strict";
import { shouldShowReturnPost, knownSince, isQuietPath, RETURN_MODAL_SINCE } from "./blogReturn.js";

const DAY = 24 * 60 * 60 * 1000;
const published = RETURN_MODAL_SINCE + DAY;
const post = { slug: "the-plan", title: "The plan", published_at: new Date(published).toISOString() };
const now = published + 2 * DAY;
const before = new Date(published - 3 * DAY).toISOString();
const after = new Date(published + DAY).toISOString();

test("a visitor from before the post sees it when they come back", () => {
  assert.equal(shouldShowReturnPost({ post, lastVisit: before, path: "/", now }), true);
});

test("a first visit never sees it", () => {
  assert.equal(shouldShowReturnPost({ post, path: "/", now }), false);
});

test("someone who first arrived after the post does not see it", () => {
  assert.equal(shouldShowReturnPost({ post, lastVisit: after, firstTouch: after, path: "/", now }), false);
});

test("an older first touch or account counts as returning", () => {
  assert.equal(shouldShowReturnPost({ post, lastVisit: after, firstTouch: before, path: "/", now }), true);
  assert.equal(shouldShowReturnPost({ post, lastVisit: after, accountCreatedAt: before, path: "/", now }), true);
  assert.equal(shouldShowReturnPost({ post, firstTouch: published - DAY, path: "/", now }), true);
});

test("shows once per post", () => {
  assert.equal(shouldShowReturnPost({ post, lastVisit: before, seenSlug: "the-plan", path: "/", now }), false);
  assert.equal(shouldShowReturnPost({ post, lastVisit: before, seenSlug: "older-post", path: "/", now }), true);
});

test("stale posts and posts from before launch never pop up", () => {
  assert.equal(shouldShowReturnPost({ post, lastVisit: before, path: "/", now: published + 15 * DAY }), false);
  const old = { ...post, published_at: new Date(RETURN_MODAL_SINCE - DAY).toISOString() };
  assert.equal(shouldShowReturnPost({ post: old, lastVisit: "2026-01-01", path: "/", now }), false);
});

test("quiet pages skip it", () => {
  for (const path of ["/blog", "/blog/the-plan", "/signup", "/checkout/x", "/scan", "/orders/1"]) {
    assert.equal(isQuietPath(path), true, path);
    assert.equal(shouldShowReturnPost({ post, lastVisit: before, path, now }), false, path);
  }
  for (const path of ["/", "/library", "/issue/gcd-1", "/blogger"]) assert.equal(isQuietPath(path), false, path);
});

test("bad input is ignored", () => {
  assert.equal(shouldShowReturnPost({ post: null, lastVisit: before, path: "/", now }), false);
  assert.equal(shouldShowReturnPost({ post: { ...post, published_at: "nope" }, lastVisit: before, path: "/", now }), false);
  assert.equal(knownSince({ lastVisit: "junk", firstTouch: null }), null);
  assert.equal(knownSince({ firstTouch: 5, lastVisit: 9 }), 5);
});

test("a post time with no zone is UTC, whatever the visitor's clock", () => {
  // The database returns published_at as UTC without a zone.
  const zoneless = { slug: "longboxes", title: "New", published_at: "2027-01-01T22:29:29.124" };
  const minuteLater = Date.parse("2027-01-01T22:30:29Z");
  assert.equal(shouldShowReturnPost({ post: zoneless, lastVisit: "2026-12-20T18:00:00Z", path: "/", now: minuteLater }), true);
  const spaced = { ...zoneless, published_at: "2027-01-01 22:29:29.124" };
  assert.equal(shouldShowReturnPost({ post: spaced, lastVisit: "2026-12-20T18:00:00Z", path: "/", now: minuteLater }), true);
  // A visit after it went up (in UTC) doesn't count as "before".
  assert.equal(shouldShowReturnPost({ post: zoneless, lastVisit: "2027-01-01T23:00:00Z", path: "/", now: minuteLater + DAY }), false);
  assert.equal(knownSince({ lastVisit: "2027-01-01 10:00:00" }), Date.parse("2027-01-01T10:00:00Z"));
});
