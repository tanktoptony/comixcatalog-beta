import { test } from "node:test";
import assert from "node:assert/strict";
import { matchFitsYear, pickRequestMatch, requestCheckKey, requestCheckRows } from "./requestCheck.js";

test("the title as typed goes first, then the shorter cover names", () => {
  const rows = requestCheckRows({ title: "The Mighty Avengers", issue_number: "243", year: "1984", publisher: "Marvel" });
  assert.equal(rows[0].series, "The Mighty Avengers");
  assert.ok(rows.some((row) => row.series === "Avengers"));
  for (const [index, row] of rows.entries()) {
    assert.equal(row.i, index);
    assert.equal(row.issue, "243");
    assert.equal(row.issue_year, "1984");
    assert.equal(row.publisher, "Marvel");
  }
});

test("no title, no check; a year that isn't one is left out", () => {
  assert.deepEqual(requestCheckRows({ title: "  " }), []);
  assert.equal(requestCheckRows({ title: "Spawn", year: "12" })[0].issue_year, "");
  assert.equal(requestCheckRows({ title: "Spawn" }).length, 1);
});

test("only an exact match is offered, the earliest row first", () => {
  assert.equal(pickRequestMatch([{ i: 0, result: "not_found" }, { i: 1, result: "pick", choices: [] }]), null);
  const match = pickRequestMatch([
    { i: 2, result: "matched", gcd_issue_id: 30 },
    { i: 0, result: "not_found" },
    { i: 1, result: "matched", gcd_issue_id: 20 },
  ]);
  assert.equal(match.gcd_issue_id, 20);
  assert.equal(pickRequestMatch(null), null);
});

test("editing any field means checking again", () => {
  const a = requestCheckKey({ title: "Spawn", issue_number: "1" });
  assert.equal(a, requestCheckKey({ title: " spawn ", issue_number: "1", notes: "anything" }));
  assert.notEqual(a, requestCheckKey({ title: "Spawn", issue_number: "2" }));
});

test("a match from before the typed year is not offered", () => {
  assert.equal(matchFitsYear({ typedYear: "2025", matchYear: 1972, unnumbered: false }), false);
  assert.equal(matchFitsYear({ typedYear: "2015", matchYear: 2016, unnumbered: false }), true);
  assert.equal(matchFitsYear({ typedYear: "2016", matchYear: 2015, unnumbered: false }), true);
  assert.equal(matchFitsYear({ typedYear: "", matchYear: 1972, unnumbered: false }), true);
  assert.equal(matchFitsYear({ typedYear: "2015", matchYear: null, unnumbered: false }), true);
});

test("a book filed with no number, asked for by number, must be from the typed year", () => {
  assert.equal(matchFitsYear({ typedYear: "2015", matchYear: 2016, unnumbered: true, typedNumber: "001" }), false);
  assert.equal(matchFitsYear({ typedYear: "2024", matchYear: 2024, unnumbered: true, typedNumber: "1" }), true);
  assert.equal(matchFitsYear({ typedYear: "", matchYear: 2016, unnumbered: true, typedNumber: "1" }), true);
});

test("a trade asked for with no number may be a year off", () => {
  assert.equal(matchFitsYear({ typedYear: "2022", matchYear: 2021, unnumbered: true }), true);
  assert.equal(matchFitsYear({ typedYear: "2022", matchYear: 2019, unnumbered: true }), false);
});
