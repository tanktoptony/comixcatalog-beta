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

import { photoBookIds, pickPhotoCopy, blankOnSiteIds } from "./coverPicks.js";

test("photo prompt: blank books with no candidates, or answered none", () => {
  const ids = photoBookIds({
    blankIssueIds: [1, 2, 3, 4, 5, 6, "1"],
    candidateIssueIds: [2, 3, 4],
    picks: [
      { gcd_issue_id: 3, candidate_id: null, canonical_cover_id: null }, // none of these
      { gcd_issue_id: 4, candidate_id: 9, canonical_cover_id: null }, // picked, cover pending
    ],
    photographedIssueIds: [6], // their copy already shows their photo
  });
  assert.deepEqual(ids, [1, 3, 5]);
});

test("a photo goes on the named copy, else the first copy with no photo", () => {
  const copies = [
    { id: "a", user_cover_url: "https://x/comic-covers/library/a.jpg" },
    { id: "b", user_cover_url: null },
    { id: "c", user_cover_url: null },
  ];
  assert.equal(pickPhotoCopy(copies, "c").id, "c");
  assert.equal(pickPhotoCopy(copies).id, "b");
  assert.equal(pickPhotoCopy([copies[0]]).id, "a", "every copy has a photo: the first one is replaced");
  assert.equal(pickPhotoCopy(copies, "someone-elses"), null, "a copy that isn't theirs");
  assert.equal(pickPhotoCopy([]), null);
  assert.equal(pickPhotoCopy(null), null);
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
