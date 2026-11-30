import { test } from "node:test";
import assert from "node:assert/strict";
import { openPickBooks, canonicalRowForPick, storagePathForPick, buildCoverPickEmail } from "./coverPicks.js";

const cand = (id, gcd, extra = {}) => ({ id, gcd_issue_id: gcd, source: "retailer", label: `shop ${id}`, image_url: `https://cdn.example/${id}.jpg`, page_url: `https://shop.example/p/${id}`, sort_order: id, is_variant: false, ...extra });

test("only owned, uncovered, unanswered books are open", () => {
  const books = openPickBooks({
    ownedIssueIds: [1, 2, 3, "4"],
    candidates: [cand(1, 1), cand(2, 2), cand(3, 3), cand(4, 4), cand(5, 99)],
    coveredIssueIds: [2],
    pickedIssueIds: ["3"],
  });
  assert.deepEqual(books.map((b) => b.gcdIssueId), [1, 4]);
});

test("main covers come before variants, then sort order", () => {
  const [book] = openPickBooks({
    ownedIssueIds: [7],
    candidates: [cand(3, 7, { is_variant: true, sort_order: 0 }), cand(2, 7, { sort_order: 5 }), cand(1, 7, { sort_order: 9 })],
  });
  assert.deepEqual(book.candidates.map((c) => c.id), [2, 1, 3]);
});

test("a book shows at most eight candidates", () => {
  const [book] = openPickBooks({ ownedIssueIds: [7], candidates: Array.from({ length: 12 }, (_, i) => cand(i + 1, 7)) });
  assert.equal(book.candidates.length, 8);
});

test("a pick becomes an issue-linked cover with no volume pin", () => {
  const row = canonicalRowForPick({
    candidate: cand(5, 10, { source: "comicvine", label: "ComicVine: Pitt #1" }),
    issue: { gcd_id: 10, issue_number: "1", series_gcd_id: 4873 },
    series: { name: "Pitt", year_began: 1993, publisher: "Image" },
    storagePath: storagePathForPick({ seriesGcdId: 4873, gcdIssueId: 10, candidateId: 5 }),
    username: "xabbott",
  });
  assert.equal(row.gcd_issue_id, 10);
  assert.equal(row.series_gcd_id, 4873);
  assert.equal(row.comicvine_volume_id, null);
  assert.equal(row.external_issue_id, null);
  assert.equal(row.match_confidence, "member_pick");
  assert.equal(row.source, "comicvine");
  assert.equal(row.series_year, 1993);
  assert.equal(row.storage_path, "picks/series-4873/10-5.jpg");
  assert.match(row.source_issue_url, /#gcd-10$/);
  assert.match(row.description, /@xabbott/);
});

test("the email names up to five books and links the pick page", () => {
  const books = Array.from({ length: 7 }, (_, i) => ({ title: `Book <${i}>` }));
  const m = buildCoverPickEmail({ email: "a@example.com", username: "bob", books, unsubscribeUrl: "https://www.comixcatalog.com/unsubscribe/tips?token=x" });
  assert.equal(m.subject, "Which covers are your 7 books?");
  assert.match(m.text, /and 2 more/);
  assert.match(m.text, /\/covers\/pick\?utm_source=email/);
  assert.match(m.html, /Book &lt;0&gt;/);
  assert.doesNotMatch(m.html, /Book <0>/);
  assert.doesNotMatch(m.text + m.html, /—/);
});

import { photoBookIds, photoCheck, photoCheckMessage, titlesAgree, isOwnLibraryPhoto, storagePathForPhoto, canonicalRowForPhoto, blankOnSiteIds } from "./coverPicks.js";

test("photo prompt: blank books with no candidates, or answered none", () => {
  const ids = photoBookIds({
    blankIssueIds: [1, 2, 3, 4, 5, "1"],
    candidateIssueIds: [2, 3, 4],
    picks: [
      { gcd_issue_id: 3, candidate_id: null, canonical_cover_id: null }, // none of these
      { gcd_issue_id: 4, candidate_id: 9, canonical_cover_id: null }, // picked, cover pending
      { gcd_issue_id: 5, candidate_id: null, canonical_cover_id: "abc" }, // photographed
    ],
  });
  assert.deepEqual(ids, [1, 3]);
});

test("titles agree on containment or a third of shared words", () => {
  assert.equal(titlesAgree("Kamandi", "Kamandi, the Last Boy on Earth"), true);
  assert.equal(titlesAgree("The Complete Spider-Man", "Complete Spider-Man"), true);
  assert.equal(titlesAgree("Batman", "Tug & Buster"), false);
  assert.equal(titlesAgree("", "Pitt"), false);
});

test("photo check refuses non-covers and confident different books only", () => {
  const book = { seriesName: "Tug & Buster", issueNumber: "2" };
  assert.deepEqual(photoCheck({ is_comic_cover: false, confidence: "high" }, book), { ok: false, reason: "not_a_cover" });
  assert.equal(photoCheck({ is_comic_cover: true, confidence: "high", series_title: "Tug and Buster", issue_number: "2" }, book).ok, true);
  assert.deepEqual(photoCheck({ is_comic_cover: true, confidence: "high", series_title: "Tug & Buster", issue_number: "1" }, book), { ok: false, reason: "different_issue", read: "Tug & Buster #1" }, "the issue next to it on the shelf");
  assert.equal(photoCheck({ is_comic_cover: true, confidence: "high", series_title: "Bone", issue_number: "2" }, book).ok, true, "title misread still passes");
  assert.equal(photoCheck({ is_comic_cover: true, confidence: "high", series_title: "Zdarsky Comic News", issue_number: "13" }, { seriesName: "Zdarsky Comic News", issueNumber: "12 (13)" }).ok, true, "either number in a GCD label counts");
  assert.equal(photoCheck({ is_comic_cover: true, confidence: "high", series_title: "Kamandi", issue_number: "" }, { seriesName: "Kamandi", issueNumber: "13" }).ok, true, "no readable number");
  assert.equal(photoCheck({ is_comic_cover: true, confidence: "low", series_title: "Batman", issue_number: "9" }, book).ok, true);
  const wrong = photoCheck({ is_comic_cover: true, confidence: "high", series_title: "Batman", issue_number: "#497" }, book);
  assert.deepEqual(wrong, { ok: false, reason: "different_book", read: "Batman #497" });
  assert.match(photoCheckMessage(wrong, "Tug & Buster #2"), /looks like Batman #497, not Tug & Buster #2/);
  assert.equal(photoCheck({ is_comic_cover: true, confidence: "high", series_title: "Batman", issue_number: "1" }, { seriesName: "Kamandi", issueNumber: "[nn]" }).ok, true, "no number to compare");
});

test("only our own library photos can be reused", () => {
  const base = "https://x.supabase.co";
  assert.equal(isOwnLibraryPhoto(`${base}/storage/v1/object/public/comic-covers/library/abc.jpg`, base), true);
  assert.equal(isOwnLibraryPhoto(`${base}/storage/v1/object/public/canonical-covers/a.jpg`, base), false);
  assert.equal(isOwnLibraryPhoto("https://evil.example/comic-covers/a.jpg", base), false);
  assert.equal(isOwnLibraryPhoto(`${base}/storage/v1/object/public/comic-covers/../x`, base), false);
  assert.equal(isOwnLibraryPhoto(null, base), false);
});

test("a photo becomes a member_photo cover with no volume pin and a unique source url", () => {
  const path = storagePathForPhoto({ seriesGcdId: 77, gcdIssueId: 58289, userId: "10c96c1c-ba04-4504", stamp: 123 });
  assert.equal(path, "photos/series-77/58289-10c96c1c-123.jpg");
  const row = canonicalRowForPhoto({ issue: { gcd_id: 58289, issue_number: "2", series_gcd_id: 77 }, series: { name: "TUG & buster", year_began: 1995, publisher: null }, storagePath: path, username: "thrice347", userId: "u1", stamp: 123 });
  assert.equal(row.match_confidence, "member_photo");
  assert.equal(row.source, "member_photo");
  assert.equal(row.comicvine_volume_id, null);
  assert.equal(row.gcd_issue_id, 58289);
  assert.equal(row.source_issue_url, "member-photo:gcd-58289:u1:123");
  assert.equal(row.description, "Photo of @thrice347's copy");
});

test("blank-on-site reads the library route and fails loudly", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body).gcd_issue_ids);
    return { ok: true, json: async () => ({ items: { "gcd-1": { cover: null }, "gcd-2": { cover: "https://c/x.jpg" }, "gcd-3": { cover: "/fallback-cover.png" } } }) };
  };
  assert.deepEqual(await blankOnSiteIds([1, 2, 3, 4], { baseUrl: "https://site/", fetchImpl, batchSize: 2 }), [1, 3]);
  assert.deepEqual(calls, [[1, 2], [3, 4]]);
  await assert.rejects(blankOnSiteIds([1], { baseUrl: "https://site", fetchImpl: async () => ({ ok: false, status: 500 }) }), /500/);
});

import { isBlankCover } from "./coverPicks.js";

test("a blank cover is missing or the placeholder", () => {
  assert.equal(isBlankCover(null), true);
  assert.equal(isBlankCover(""), true);
  assert.equal(isBlankCover("/fallback-cover.png"), true);
  assert.equal(isBlankCover("https://x.supabase.co/storage/v1/object/public/canonical-covers/a.jpg"), false);
});
