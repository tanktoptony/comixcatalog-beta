import { test } from "node:test";
import assert from "node:assert/strict";
import { splitHeadline } from "./brandCard.js";
import {
  bannerUrl,
  facebookMessage,
  instagramCaption,
  isInWindow,
  isMissingPermission,
  ledgerKey,
  patreonEmail,
  pendingChannels,
} from "./blogCrossPost.js";

const SITE = "https://www.comixcatalog.com";
const post = { slug: "worth-and-who-has-it", title: "What your books are worth", excerpt: "Values from a real guide.", published_at: "2026-11-24T15:00:00Z" };
const now = new Date("2026-11-24T16:00:00Z");

test("a new post needs every channel", () => {
  assert.deepEqual(pendingChannels(post, new Set(), now), ["instagram", "facebook", "patreon"]);
});

test("Instagram shares the bot's key, so the weekly slot never repeats the post", () => {
  assert.equal(ledgerKey("instagram", "x"), "brand:blog:x");
  const posted = new Set(["brand:blog:worth-and-who-has-it", "patreon:blog:worth-and-who-has-it"]);
  assert.deepEqual(pendingChannels(post, posted, now), ["facebook"]);
});

test("posts from before the feature, or older than the window, are left alone", () => {
  assert.equal(isInWindow("2026-11-10T00:00:00Z", now), false);
  assert.deepEqual(pendingChannels({ ...post, published_at: "2026-11-24T15:00:00Z" }, new Set(), new Date("2026-12-05T00:00:00Z")), []);
  assert.equal(isInWindow("not a date", now), false);
});

test("Instagram points at the bio; Facebook carries the link", () => {
  assert.match(instagramCaption(post), /Link in bio/);
  assert.doesNotMatch(instagramCaption(post), /https?:\/\//);
  assert.match(facebookMessage(post, SITE), /https:\/\/www\.comixcatalog\.com\/blog\/worth-and-who-has-it/);
});

test("the Patreon email escapes text and lists what else went out", () => {
  const email = patreonEmail({ post: { ...post, title: "Batman & <Robin>" }, siteUrl: SITE, imageUrl: "https://x/card.png", results: { Instagram: "posted" } });
  assert.match(email.subject, /Patreon post ready/);
  assert.match(email.html, /Batman &amp; &lt;Robin&gt;/);
  assert.match(email.html, /Instagram:<\/b> posted/);
});

test("a missing Facebook permission is told apart from an outage", () => {
  assert.equal(isMissingPermission({ code: 200, message: "(#200) requires pages_manage_posts permission" }), true);
  assert.equal(isMissingPermission({ code: 2, message: "Service temporarily unavailable" }), false);
});

test("bannerUrl takes only a standalone image on the first line", () => {
  const url = "https://x.supabase.co/storage/v1/object/public/comic-covers/blog/a/banner.jpg";
  assert.equal(bannerUrl(`![Banner](${url})\n\nHey collectors`), url);
  assert.equal(bannerUrl(`\n  ![Banner](${url})\r\nText`), url);
  assert.equal(bannerUrl(`Intro line\n\n![Later](${url})`), null);
  assert.equal(bannerUrl(`![x](http://insecure.example/a.jpg)`), null);
  assert.equal(bannerUrl(""), null);
  assert.equal(bannerUrl(null), null);
});

test("splitHeadline ends the card headline on a gold phrase", () => {
  assert.deepEqual(splitHeadline("What's live, and what's coming through March"), ["What's live,", "and what's coming through March"]);
  assert.deepEqual(splitHeadline("What your books are worth, and who else has them"), ["What your books are worth,", "and who else has them"]);
  assert.deepEqual(splitHeadline("Every book you own in one place"), ["Every book you own in", "one place"]);
  assert.deepEqual(splitHeadline("Short title"), ["Short title", ""]);
});
