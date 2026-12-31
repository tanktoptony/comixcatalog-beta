import assert from "node:assert/strict";
import test from "node:test";
import {
  autoMapColumns, autoMapHeaders, clampQuantity, coverLetterRetries, mergeCoverLetterResults, splitCoverLetter, inferSlab, legacySeriesAlias, listFromRow, rawConditionFromNumber, rawConditionName, mapRow, parseGrade, parsePrice, parseYear, pickSheet, planOwnedCopies,
  narrowHolders, runSequentialBatches, seriesFormatLabel, shownNumber, splitBatches, splitBatchesBy, splitFullTitle, splitSeriesTitle, statusFromValue,
  tableFromGrid, wishlistFromFilename,
  closestGiveaways, commaTheAlias, giveawayEvent, giveawayTitle, importIssueNumber, innerTheDropped, publisherNameDropped,
} from "./import.js";

test("reads the series, issue and variant out of a whole-book title", () => {
  assert.deepEqual(splitFullTitle("Batman #1"), { series: "Batman", issue: "1", variant: null });
  assert.deepEqual(splitFullTitle("Batman Annual #1"), { series: "Batman Annual", issue: "1", variant: null });
  assert.deepEqual(splitFullTitle("Batman #125 Cover B Mattina Variant"), { series: "Batman", issue: "125", variant: "Cover B Mattina Variant" });
  assert.deepEqual(splitFullTitle("Batman #1 Cover #2 Variant"), { series: "Batman", issue: "1", variant: "Cover #2 Variant" });
  assert.deepEqual(splitFullTitle("Hawkeye #1 (of 6)"), { series: "Hawkeye", issue: "1", variant: null });
  assert.equal(splitFullTitle("What If? #1/2").issue, "1/2");
  assert.equal(splitFullTitle("Uncanny X-Men #1.MU").issue, "1.MU");
  assert.equal(splitFullTitle("Saga Vol. 1 TP"), null);
  assert.equal(splitFullTitle("Batman"), null);
  assert.equal(splitFullTitle("#1"), null);
});

// League's own help says the export is Excel and holds collection, wish list
// and read list. mylar-league writes its import layout as publisher, series,
// full title, date, in collection, in wish list, read. The header names here
// are a best reading of that, so the content-based tests below matter more.
const LEAGUE_GRID = [
  ["Publisher", "Series", "Full Title", "Release Date", "In Collection", "In Wish List", "Read"],
  ["DC Comics", "Batman", "Batman #125 Cover B Mattina Variant", new Date("2022-08-16T00:00:00Z"), 1, 0, 1],
  ["DC Comics", "Batman", "Batman Annual #1", new Date("2012-05-30T00:00:00Z"), 1, 0, 0],
  ["Image Comics", "Saga (2012)", "Saga #3", new Date("2012-05-09T00:00:00Z"), 0, 1, 0],
  ["Marvel Comics", "Hawkeye", "Hawkeye #1", new Date("2012-08-01T00:00:00Z"), 0, 0, 1],
];

test("a League file maps and lands every row on the right list", () => {
  const { headers, rows } = tableFromGrid(LEAGUE_GRID);
  const mapping = autoMapColumns(headers, rows);
  assert.equal(mapping["Full Title"], "full_title");
  const mapped = rows.map((raw, i) => mapRow(raw, i, mapping));
  assert.deepEqual(mapped.map(({ series, issue, issue_year }) => [series, issue, issue_year]), [
    ["Batman", "125", 2022], ["Batman Annual", "1", 2012], ["Saga", "3", 2012], ["Hawkeye", "1", 2012],
  ]);
  assert.equal(mapped[0].variant, "Cover B Mattina Variant");
  assert.equal(mapped[2].series_year, 2012);
  assert.deepEqual(mapped.map((row) => row.skip ? "skip" : row.status), ["owned", "owned", "wishlist", "skip"]);
});

test("a whole-book column is found by its values whatever it is called", () => {
  for (const name of ["Title", "Item", "Name"]) {
    const { headers, rows } = tableFromGrid([[name, "Publisher"], ["Batman #1", "DC Comics"], ["Saga #2", "Image"], ["Saga Vol. 1 TP", "Image"]]);
    const mapping = autoMapColumns(headers, rows);
    assert.equal(mapping[name], "full_title");
    assert.deepEqual([mapRow(rows[0], 0, mapping).series, mapRow(rows[0], 0, mapping).issue], ["Batman", "1"]);
    const trade = mapRow(rows[2], 2, mapping);
    assert.deepEqual([trade.series, trade.issue], ["Saga Vol. 1 TP", undefined]);
  }
});

test("finds the header below a title line, and copes with no header", () => {
  const titled = tableFromGrid([["My Comics export"], [], ["Series", "Issue"], ["Batman", 1]]);
  assert.deepEqual(titled.headers, ["Series", "Issue"]);
  assert.deepEqual(titled.rows, [{ Series: "Batman", Issue: "1" }]);
  const bare = tableFromGrid([["DC Comics", "Batman", "Batman #1", "2011-09-21", 1, 0, 0], ["Image", "Saga", "Saga #2", "2012-04-11", 1, 0, 0]]);
  assert.equal(bare.rows.length, 2);
  assert.equal(autoMapColumns(bare.headers, bare.rows)["Column 3"], "full_title");
});

test("repeated and blank headers don't overwrite each other", () => {
  const { headers } = tableFromGrid([["Series", "Issue", "", "Notes", "Notes"], ["Batman", "1", "x", "a", "b"]]);
  assert.deepEqual(headers, ["Series", "Issue", "Column 3", "Notes", "Notes (2)"]);
});

test("one column per field, the closest name winning", () => {
  const mapping = autoMapHeaders(["Title", "Series", "Issue", "Release Date", "Cover Date"]);
  assert.deepEqual(Object.values(mapping), ["", "series", "issue", "year", ""]);
});

test("list flags: owned beats wanted, neither is left out, no flags says nothing", () => {
  assert.equal(listFromRow({ in_collection: "1", in_wishlist: "1" }), "owned");
  assert.equal(listFromRow({ in_collection: "0", in_wishlist: "1" }), "wishlist");
  assert.equal(listFromRow({ in_collection: "Yes" }), "owned");
  assert.equal(listFromRow({ in_collection: "No", in_wishlist: "No" }), "skip");
  assert.equal(listFromRow({ in_wishlist: "0" }), null);
  assert.equal(listFromRow({ status: "Read List" }), "skip");
  assert.equal(listFromRow({}), null);
});

test("picks the biggest sheet and names the others", () => {
  const { sheet, others } = pickSheet([
    { sheet: "Notes", data: [["a"]] },
    { sheet: "Empty", data: [[null, ""]] },
    { sheet: "Comics", data: [["Series", "Issue"], ["Batman", 1]] },
  ]);
  assert.equal(sheet.sheet, "Comics");
  assert.deepEqual(others, ["Notes"]);
  assert.equal(pickSheet([]).sheet, null);
});

test("a CLZ-style file keeps its own columns and its own status", () => {
  const { headers, rows } = tableFromGrid([
    ["Series", "Issue", "Full Title", "Publisher", "Collection", "Collection Status", "Grade"],
    ["X-Men (1991)", "1", "X-Men, Vol. 2 #1: Rubicon", "Marvel", "Main", "Wish List", "9.8"],
    ["Amazing Spider-Man, The", "300", "Amazing Spider-Man #300: Venom", "Marvel", "Main", "In Collection", "6.0"],
  ]);
  const mapping = autoMapColumns(headers, rows);
  assert.equal(mapping.Collection, "");
  const [first, second] = rows.map((raw, i) => mapRow(raw, i, mapping));
  assert.deepEqual([first.series, first.issue, first.series_year, first.skip], ["X-Men", "1", 1991, undefined]);
  assert.equal(statusFromValue(first.status), "wishlist");
  assert.deepEqual([second.series, second.issue], ["The Amazing Spider-Man", "300"]);
  assert.equal(statusFromValue(second.status), "owned");
});

test("CLZ collection statuses leave sold books out", () => {
  const expected = {
    "In Collection": "owned", "For Sale": "owned", "On Order": "owned", "Wish List": "wishlist",
    Sold: "skip", "Not in Collection": "skip",
  };
  for (const [status, list] of Object.entries(expected)) {
    const row = mapRow({ Series: "Batman", Issue: "1", Status: status }, 0, { Series: "series", Issue: "issue", Status: "status" });
    assert.equal(row.skip ? "skip" : statusFromValue(row.status), list, status);
  }
  for (const status of ["notowned", "traded", "gone"]) assert.equal(listFromRow({ status }), "skip");
});

test("a blank Collection column doesn't drop the file", () => {
  const rows = [{ Series: "Batman", Issue: "1", Collection: "" }];
  const mapping = autoMapColumns(["Series", "Issue", "Collection"], rows);
  assert.equal(mapping.Collection, "");
  assert.equal(mapRow(rows[0], 0, mapping).skip, undefined);
});

test("auto-maps CLZ headers", () => {
  const headers = ["Series", "Issue", "Variant Description", "Publisher", "Release Date", "Grade", "Grading Company", "Slab Certification Number", "Purchase Price", "Notes", "Storage Box", "Quantity"];
  assert.deepEqual(Object.values(autoMapHeaders(headers)), ["series", "issue", "variant", "publisher", "year", "grade", "slab_company", "cert", "price_paid", "notes", "", "quantity"]);
});

test("prefers CLZ's variant description over its letter", () => {
  const mapping = autoMapHeaders(["Variant", "Variant Description"]);
  assert.deepEqual(mapping, { Variant: "", "Variant Description": "variant" });
});

test("auto-maps a ComixCatalog export", () => {
  const headers = ["series_title", "issue_number", "publisher", "release_year", "status", "condition", "slab_company", "grade_numeric", "slab_cert_number", "purchase_price", "market_value", "notes", "added_at", "source", "series_year", "variant", "copy_number", "grade"];
  const mapping = autoMapHeaders(headers);
  assert.equal(mapping.series_title, "series");
  assert.equal(mapping.issue_number, "issue");
  assert.equal(mapping.publisher, "publisher");
  assert.equal(mapping.release_year, "year");
  assert.equal(mapping.status, "status");
  assert.equal(mapping.grade, "grade");
  assert.equal(mapping.grade_numeric, "");
  assert.equal(mapping.condition, "");
  assert.equal(mapping.slab_company, "slab_company");
  assert.equal(mapping.slab_cert_number, "cert");
  assert.equal(mapping.purchase_price, "price_paid");
  assert.equal(mapping.notes, "notes");
  assert.equal(mapping.series_year, "series_year");
  assert.equal(mapping.variant, "variant");
  const row = mapRow({ series_title: "Batman", issue_number: "1", series_year: "2016" }, 0, mapping);
  assert.equal(row.series_year, 2016);
  for (const [status, expected] of [["owned", "owned"], ["for_sale", "owned"], ["wishlist", "wishlist"]]) assert.equal(statusFromValue(status), expected);
});

test("auto-maps League-style and punctuation-insensitive headers", () => {
  const league = ["Title", "Issue #", "Publisher", "Cover Date", "Condition", "Price Paid", "Qty"];
  assert.deepEqual(Object.values(autoMapHeaders(league)), ["series", "issue", "publisher", "year", "grade", "price_paid", "quantity"]);
  assert.deepEqual(autoMapHeaders(["  SERIES-NAME ", "iSsUe_#", "CERT.#"]), {
    "  SERIES-NAME ": "series", "iSsUe_#": "issue", "CERT.#": "cert",
  });
});

test("parses grade, price, year, and quantity edges", () => {
  assert.deepEqual(parseGrade("NM/M 9.8"), { numeric: 9.8, condition: null });
  assert.deepEqual(parseGrade("Very Fine"), { numeric: null, condition: "Very Fine" });
  assert.equal(parsePrice("$1,234.50"), 1234.5);
  assert.equal(parsePrice("free"), null);
  assert.equal(parseYear("Oct 1991"), 1991);
  assert.equal(parseYear("unknown"), null);
  assert.equal(clampQuantity(99), 20);
});

test("quantity plans only missing copies and continues copy numbers", () => {
  const copies = (rows, existing) => planOwnedCopies(rows, new Map(existing)).inserts.map((item) => item.copy_number);
  assert.deepEqual(copies([{ i: 0, gcd_issue_id: 7, quantity: 3 }], [[7, { count: 1, maxCopy: 1 }]]), [2, 3]);
  assert.deepEqual(copies([{ i: 0, gcd_issue_id: 7, quantity: 1 }], [[7, { count: 2, maxCopy: 2 }]]), []);
});

test("two rows for one issue are two copies, and re-importing them adds nothing", () => {
  const rows = [
    { i: 0, gcd_issue_id: 44451, grade: "9.8", slab_company: "CGC" },
    { i: 1, gcd_issue_id: 44451, grade: "6.0" },
  ];
  const first = planOwnedCopies(rows, new Map());
  assert.deepEqual(first.inserts.map((item) => [item.row.i, item.copy_number]), [[0, 1], [1, 2]]);
  const again = planOwnedCopies(rows, new Map([[44451, { count: 2, maxCopy: 2 }]]));
  assert.equal(again.inserts.length, 0);
  assert.deepEqual(again.outcomes.map((item) => item.outcome), ["skipped_existing", "skipped_existing"]);
});

test("batches keep every row of an issue together", () => {
  const rows = Array.from({ length: 1200 }, (_, i) => ({ i, gcd_issue_id: Math.floor(i / 3) }));
  const batches = splitBatchesBy(rows, (row) => row.gcd_issue_id);
  assert.ok(batches.every((batch) => batch.length <= 200));
  const batchOf = new Map();
  batches.forEach((batch, index) => batch.forEach((row) => {
    const seen = batchOf.get(row.gcd_issue_id);
    assert.ok(seen == null || seen === index, `issue ${row.gcd_issue_id} split across batches`);
    batchOf.set(row.gcd_issue_id, index);
  }));
  assert.equal(batches.flat().length, 1200);
});

test("splits years, volumes and trailing articles out of export titles", () => {
  assert.deepEqual(splitSeriesTitle("X-Men (1991)"), { title: "X-Men", seriesYear: 1991 });
  assert.deepEqual(splitSeriesTitle("Amazing Spider-Man (1963 - 1998)"), { title: "Amazing Spider-Man", seriesYear: 1963 });
  assert.deepEqual(splitSeriesTitle("Saga (2012-present)"), { title: "Saga", seriesYear: 2012 });
  assert.deepEqual(splitSeriesTitle("Amazing Spider-Man, The"), { title: "The Amazing Spider-Man", seriesYear: null });
  assert.deepEqual(splitSeriesTitle("Daredevil, Vol. 2"), { title: "Daredevil", seriesYear: null });
  assert.deepEqual(splitSeriesTitle("Eternals (Vol. 3)"), { title: "Eternals", seriesYear: null });
  assert.deepEqual(splitSeriesTitle("X-Men (Vol. 2) (1991)"), { title: "X-Men", seriesYear: 1991 });
  assert.deepEqual(splitSeriesTitle("1985"), { title: "1985", seriesYear: null });
  assert.deepEqual(splitSeriesTitle("Fantastic Four, Vol. 1 Annual"), { title: "Fantastic Four Annual", seriesYear: null });
  assert.deepEqual(splitSeriesTitle("The West Coast Avengers, Vol. 2 Annual"), { title: "The West Coast Avengers Annual", seriesYear: null });
});

// hossman12's export (Dec 30, 2026): 825 books missed on the publisher in brackets.
test("drops a publisher written in brackets after the title", () => {
  assert.equal(publisherNameDropped("Transformers (Marvel)"), "Transformers");
  assert.equal(publisherNameDropped("Dreadstar (First Comics)"), "Dreadstar");
  assert.equal(publisherNameDropped("Turok: Son of Stone (Western)"), "Turok: Son of Stone");
  assert.equal(publisherNameDropped("Star Wars, Vol. 1 (Marvel)"), "Star Wars");
  assert.equal(publisherNameDropped("Battlestar Galactica, Vol. 1 (Marvel Comics)"), "Battlestar Galactica");
  assert.equal(publisherNameDropped("Flash Gordon (Western Publishing Co.)"), "Flash Gordon");
  assert.equal(publisherNameDropped("Transformers"), null);
  assert.equal(publisherNameDropped("X-Men (1991)"), null);
  assert.equal(publisherNameDropped("Eternals (Vol. 3)"), null);
  assert.equal(publisherNameDropped("Marvel Collection, Vol. 2 [IT]"), null);
});

test("1,200 rows split into six sequential batches and merge in input order", async () => {
  const rows = Array.from({ length: 1200 }, (_, i) => ({ i }));
  assert.equal(splitBatches(rows).length, 6);
  let active = 0;
  let maxActive = 0;
  const merged = await runSequentialBatches(rows, async (batch) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    const result = batch.map(({ i }) => ({ i, result: "matched" })).reverse();
    active -= 1;
    return result;
  });
  assert.equal(maxActive, 1);
  assert.deepEqual(merged.map(({ i }) => i), rows.map(({ i }) => i));
});

test("detects wishlist filenames and values", () => {
  assert.equal(wishlistFromFilename("my-wishlist.csv"), true);
  assert.equal(wishlistFromFilename("collection.csv"), false);
  for (const value of ["Wishlist", "wanted", "Want List"]) assert.equal(statusFromValue(value), "wishlist");
  assert.equal(statusFromValue("In Collection", "wishlist"), "owned");
  assert.equal(statusFromValue("", "wishlist"), "wishlist");
});

test("narrowHolders uses the issue's cover year, then the publisher", () => {
  const holder = (id, year, publisher) => ({ series: { gcd_id: id, resolved_publisher_cached: publisher }, issue: { key_date: `${year}-05-00` } });
  const superman = [holder(116, 1945, "DC Comics"), holder(9001, 1987, "DC Comics"), holder(9002, 1945, "Editorial Novaro")];
  assert.deepEqual(narrowHolders(superman, { issueYear: 1945, publisher: "DC Comics" }).map((h) => h.series.gcd_id), [116]);
  assert.deepEqual(narrowHolders(superman, { issueYear: 1987 }).map((h) => h.series.gcd_id), [9001]);
  assert.equal(narrowHolders(superman, {}).length, 3);
  assert.equal(narrowHolders([holder(1, 2000, "DC")], { issueYear: 1990 }).length, 1);
});

test("narrowHolders prefers US editions over foreign ones", () => {
  const holder = (id, us) => ({ series: { gcd_id: id, us_market: us, resolved_publisher_cached: "Image Comics" }, issue: { key_date: "2012-03-00" } });
  const saga = [holder(63051, true), holder(69146, true), holder(73057, false), holder(69511, false)];
  assert.deepEqual(narrowHolders(saga, { issueYear: 2012 }).map((h) => h.series.gcd_id), [63051, 69146]);
  assert.equal(narrowHolders([holder(73057, false), holder(69511, false)], {}).length, 2);
});

test("narrowHolders prefers a single-issue comic over collected editions", () => {
  const holder = (id, format) => ({ series: { gcd_id: id, us_market: true }, issue: { key_date: "2012-03-00" }, format });
  assert.deepEqual(narrowHolders([holder(1, "Comic"), holder(2, "Trade paperback"), holder(3, "Hardcover")]).map((item) => item.series.gcd_id), [1]);
  assert.deepEqual(narrowHolders([holder(1, null), holder(2, "Collected edition")]).map((item) => item.series.gcd_id), [1]);
  assert.equal(narrowHolders([holder(1, "Comic"), holder(2, "Comic")]).length, 2);
});

test("legacy aliases only apply to their renamed issue ranges", () => {
  assert.equal(legacySeriesAlias("Uncanny X-Men", "94"), "The X-Men");
  assert.equal(legacySeriesAlias("Uncanny X-Men", "142"), null);
  assert.equal(legacySeriesAlias("Thor", "83"), "Journey into Mystery");
  assert.equal(legacySeriesAlias("Thor", "125"), "Journey into Mystery");
  assert.equal(legacySeriesAlias("Thor", "126"), null);
});

test("seriesFormatLabel tells the comic from its collected editions", () => {
  assert.equal(seriesFormatLabel({ publishing_format: "ongoing series", binding: "saddle-stitched", publication_type: "magazine" }), "Comic");
  assert.equal(seriesFormatLabel({ publishing_format: "Collected Series", binding: "Squarebound; Trade Paperback" }), "Trade paperback");
  assert.equal(seriesFormatLabel({ binding: "Hardcover" }), "Hardcover");
  assert.equal(seriesFormatLabel({ publishing_format: "collected edition" }), "Collected edition");
  assert.equal(seriesFormatLabel(null), null);
});

test("shownNumber drops an export's leading #", () => {
  assert.equal(shownNumber("#1"), "1");
  assert.equal(shownNumber(" ## 12 "), "12");
  assert.equal(shownNumber("1 [Cover A]"), "1 [Cover A]");
});

test("raw grades are saved as the condition names the grade editor offers", () => {
  assert.equal(rawConditionName("NM"), "Near Mint");
  assert.equal(rawConditionName("PR"), "Poor");
  assert.equal(rawConditionName("XX"), null);
  assert.equal(rawConditionFromNumber(9.4), "Near Mint");
  assert.equal(rawConditionFromNumber(9.0), "Very Fine");
  assert.equal(rawConditionFromNumber(6.0), "Fine");
  assert.equal(rawConditionFromNumber(4.5), "Very Good");
  assert.equal(rawConditionFromNumber(2.0), "Good");
  assert.equal(rawConditionFromNumber(1.0), "Fair");
  assert.equal(rawConditionFromNumber(0.5), "Poor");
  assert.equal(rawConditionFromNumber(10), "Mint");
  assert.equal(rawConditionFromNumber("x"), null);
});

test("a slab named only in the cert or notes column is still a slab", () => {
  assert.deepEqual(inferSlab("", "cgc cert: 3703146004"), { company: "CGC", cert: "3703146004" });
  assert.deepEqual(inferSlab("", "cgc 4525667020"), { company: "CGC", cert: "4525667020" });
  assert.deepEqual(inferSlab("", "21-4535701-094"), { company: "CBCS", cert: "21-4535701-094" });
  assert.deepEqual(inferSlab("22-25A437B-028", ""), { company: "CBCS", cert: "22-25A437B-028" });
  assert.deepEqual(inferSlab("4435143002"), { company: "CGC", cert: "4435143002" });
  assert.equal(inferSlab("", "won in a giveaway"), null);
  assert.equal(inferSlab("", "signed"), null);
  assert.equal(inferSlab("", "paid $40 at a show"), null);
});

test("a reply that isn't JSON becomes a plain message, never a JSON.parse error", async () => {
  const { nonJsonReplyMessage, readImportReply } = await import("./import.js");
  const reply = (status, body) => ({ status, text: async () => body });
  await assert.rejects(
    readImportReply(reply(504, "An error occurred with your deployment\n\nFUNCTION_INVOCATION_TIMEOUT")),
    { message: "This batch took too long to process." },
  );
  await assert.rejects(readImportReply(reply(413, "Request Entity Too Large")), { message: "This batch was too large to send." });
  await assert.rejects(readImportReply(reply(500, "<html>Internal error</html>")), { message: "The server had a problem (error 500)." });
  assert.deepEqual(await readImportReply(reply(200, '{"rows":[]}')), { rows: [] });
  assert.equal(nonJsonReplyMessage(502, "FUNCTION_INVOCATION_TIMEOUT"), "This batch took too long to process.");
  assert.equal(nonJsonReplyMessage(undefined, ""), "The server had a problem (error unknown).");
});

test("a cover letter on the issue number splits off; A is the regular cover", () => {
  assert.deepEqual(splitCoverLetter("01A"), { issue: "01", letter: "A", variant: null });
  assert.deepEqual(splitCoverLetter("#300b"), { issue: "300", letter: "B", variant: "Cover B" });
  assert.deepEqual(splitCoverLetter("4-C"), { issue: "4", letter: "C", variant: "Cover C" });
  assert.deepEqual(splitCoverLetter("0.1 D"), { issue: "0.1", letter: "D", variant: "Cover D" });
  for (const plain of ["1", "300", "1/2", "Annual 1", "1AB", "A", "", null, "nn"]) assert.equal(splitCoverLetter(plain), null, String(plain));
});

test("only misses with a cover letter get a second pass, with the bare number", () => {
  const rows = [
    { i: 0, series: "100 GIRLS", issue: "01A" },
    { i: 1, series: "AMAZING SPIDER-MAN", issue: "300" },
    { i: 2, series: "18 DAYS", issue: "04B" },
    { i: 3, series: "1872", issue: "02A" },
  ];
  const results = [
    { i: 0, result: "not_found" },
    { i: 1, result: "not_found" },
    { i: 2, result: "not_found" },
    { i: 3, result: "matched", gcd_issue_id: 9 },
  ];
  const retries = coverLetterRetries(rows, results);
  assert.deepEqual(retries.map(({ row }) => [row.i, row.series, row.issue]), [[0, "100 GIRLS", "01"], [2, "18 DAYS", "04"]]);
});

test("a second-pass match replaces the miss and carries a B cover as the variant", () => {
  const rows = [{ i: 0, series: "100 GIRLS", issue: "01A" }, { i: 1, series: "18 DAYS", issue: "04B" }, { i: 2, series: "NOPE", issue: "5A" }];
  const results = rows.map((row) => ({ i: row.i, result: "not_found", reason: "miss" }));
  const retries = coverLetterRetries(rows, results);
  const again = [
    { i: 0, result: "matched", gcd_issue_id: 11, label: "100 Girls (2004) #01" },
    { i: 1, result: "matched", gcd_issue_id: 22, label: "18 Days (2015) #04" },
    { i: 2, result: "not_found", reason: "still a miss" },
  ];
  const merged = mergeCoverLetterResults(results, retries, again);
  assert.deepEqual(merged[0], { i: 0, result: "matched", gcd_issue_id: 11, label: "100 Girls (2004) #01" });
  assert.deepEqual(merged[1], { i: 1, result: "matched", gcd_issue_id: 22, label: "18 Days (2015) #04 · Cover B", variant: "Cover B" });
  assert.deepEqual(merged[2], { i: 2, result: "not_found", reason: "miss" });
});

test("a second-pass pick keeps its choices and the variant", () => {
  const rows = [{ i: 0, series: "X-MEN", issue: "1C" }];
  const results = [{ i: 0, result: "not_found" }];
  const pick = { i: 0, result: "pick", reason: "2 volumes", candidates: [{ series_gcd_id: 1 }, { series_gcd_id: 2 }] };
  const [merged] = mergeCoverLetterResults(results, coverLetterRetries(rows, results), [pick]);
  assert.deepEqual(merged, { ...pick, variant: "Cover C" });
});

// mr_o_bil's file, Dec 2026: these were all in the catalog under GCD's names.
test("a The inside a title and the indicia name are other spellings", () => {
  assert.equal(innerTheDropped("Ben Reilly: The Scarlet Spider"), "Ben Reilly: Scarlet Spider");
  assert.equal(innerTheDropped("Gen13 / The Maxx"), "Gen13 / Maxx");
  assert.equal(innerTheDropped("The Amazing Spider-Man"), null);
  assert.equal(innerTheDropped("Theatre of Blood"), null);
  assert.equal(commaTheAlias("Peter Parker, The Spectacular Spider-Man"), "The Spectacular Spider-Man");
  assert.equal(commaTheAlias("Spectacular Spider-Man"), null);
});

test("issue numbers: a half written as ½, and a # in front", () => {
  assert.equal(importIssueNumber("½"), "1/2");
  assert.equal(importIssueNumber(" #20.NOW "), "20.NOW");
  assert.equal(importIssueNumber(null), "");
});

test("giveaway titles name the event, year and the words of the book", () => {
  assert.deepEqual(giveawayTitle("Free Comic Book Day 2024: Tons of Strange"), { event: "fcbd", year: 2024, words: ["tons", "strange"] });
  assert.deepEqual(giveawayTitle("Comics Giveaway Day 2026: Armageddon / X-Men"), { event: "fcbd", year: 2026, words: ["armageddon", "men"] });
  assert.deepEqual(giveawayTitle("Halloween ComicFest 2019: Ghost Rider - King of Hell"), { event: "hcf", year: 2019, words: ["ghost", "rider", "king", "hell"] });
  assert.equal(giveawayTitle("Free Marvel Must-Haves: March 2024"), null);
  assert.equal(giveawayTitle("Avengers"), null);
  assert.equal(giveawayEvent("Armageddon / X-Men CGD 2026"), "fcbd");
  assert.equal(giveawayEvent("Lady Mechanika HCF"), "hcf");
  assert.equal(giveawayEvent("Uncanny Avengers - Die Kang-Allianz"), null);
});

test("of the event's books, the one named by exactly the requested words wins", () => {
  const plain = { title: "Superman 1 Superman Day Special Edition" };
  const finest = { title: "DC Finest Presents Superman: Time and Time Again Superman Day Special Edition" };
  assert.deepEqual(closestGiveaways([finest, plain], giveawayTitle("Superman Day 2026: Superman").words), [plain]);
  assert.deepEqual(closestGiveaways([finest, plain], giveawayTitle("Superman Day 2026: DC Finest Presents – Superman: Time and Time Again Special Edition").words), [finest]);
  const thor = { title: "Thor: Road to War of the Realms No. 1 Halloween Comic Fest 2018" };
  assert.deepEqual(closestGiveaways([thor], ["thor"]), [thor]);
});
