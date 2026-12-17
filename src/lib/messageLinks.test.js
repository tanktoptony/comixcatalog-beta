import test from "node:test";
import assert from "node:assert/strict";
import { hasOutsideLink, linkedIssueIds, messageParts, resolveLink } from "./messageLinks.js";

test("Tony's issue link becomes an in-site link", () => {
  const body = "Your Hasbro Crosscut cover is listed as its own version: https://www.comixcatalog.com/issue/gcd-2065100\n\nThanks.";
  const parts = messageParts(body);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts[1], { type: "link", text: "https://www.comixcatalog.com/issue/gcd-2065100", href: "/issue/gcd-2065100", internal: true });
  assert.equal(parts.map((p) => p.text).join(""), body);
});

test("outside links stay full URLs", () => {
  const parts = messageParts("look at https://ebay.com/itm/123?x=1 now");
  assert.deepEqual(parts[1], { type: "link", text: "https://ebay.com/itm/123?x=1", href: "https://ebay.com/itm/123?x=1", internal: false });
});

test("trailing punctuation and brackets stay out of the link", () => {
  const parts = messageParts("Fixed (see comixcatalog.com/issue/gcd-5). Also www.example.com/a, ok?");
  const links = parts.filter((p) => p.type === "link");
  assert.deepEqual(links.map((l) => l.text), ["comixcatalog.com/issue/gcd-5", "www.example.com/a"]);
  assert.equal(links[0].href, "/issue/gcd-5");
  assert.equal(links[1].href, "https://www.example.com/a");
  assert.equal(parts.map((p) => p.text).join(""), "Fixed (see comixcatalog.com/issue/gcd-5). Also www.example.com/a, ok?");
});

test("a URL with its own parentheses keeps them", () => {
  const links = messageParts("https://en.wikipedia.org/wiki/X-Men_(film)").filter((p) => p.type === "link");
  assert.equal(links[0].text, "https://en.wikipedia.org/wiki/X-Men_(film)");
});

test("plain text, emails and non-web schemes are not links", () => {
  for (const body of ["no links here", "mail me at comixcatalog@gmail.com", "javascript:alert(1)", "ftp://x.com/a", ""]) {
    assert.ok(messageParts(body).every((p) => p.type === "text"), body);
  }
  assert.equal(resolveLink("javascript:alert(1)"), null);
  assert.deepEqual(messageParts(null), []);
});

test("issue ids come from our own issue links only, deduped, capped", () => {
  const body = "https://www.comixcatalog.com/issue/gcd-2065100 and comixcatalog.com/issue/gcd-1246285?edition=9 and https://evil.com/issue/gcd-7 and https://www.comixcatalog.com/issue/gcd-2065100 https://comixcatalog.com/issue/gcd-3 https://comixcatalog.com/issue/gcd-4";
  assert.deepEqual(linkedIssueIds(body), [2065100, 1246285, 3]);
  assert.deepEqual(linkedIssueIds("https://www.comixcatalog.com/comic/282848dc-17ac"), []);
  assert.deepEqual(linkedIssueIds("https://www.comixcatalog.com/issue/gcd-12abc"), []);
});

test("the link warning is for outside links only", () => {
  assert.equal(hasOutsideLink("see https://www.comixcatalog.com/issue/gcd-1"), false);
  assert.equal(hasOutsideLink("pay here https://paypa1.example/login"), true);
  assert.equal(hasOutsideLink("no link"), false);
});
