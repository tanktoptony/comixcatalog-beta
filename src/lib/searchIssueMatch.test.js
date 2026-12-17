import { test } from "node:test";
import assert from "node:assert/strict";
import { issueNumberMatches, issueNumberOrFilter, issueNumberParts, trailingTitleYear } from "./searchIssueMatch.js";

test("a Legacy-era issue answers to either number", () => {
  assert.deepEqual(issueNumberParts("17 (639)"), ["17", "639"]);
  assert.deepEqual(issueNumberParts("17(639)"), ["17", "639"]);
  assert.equal(issueNumberMatches("17 (639)", "17"), true);
  assert.equal(issueNumberMatches("17 (639)", "639"), true);
  assert.equal(issueNumberMatches("17 (639)", "16"), false);
  assert.equal(issueNumberMatches("1 (802)", "1"), true);
});

test("plain numbers compare as before", () => {
  assert.equal(issueNumberMatches("84", "84"), true);
  assert.equal(issueNumberMatches("84", "084"), true);
  assert.equal(issueNumberMatches("1/2", "1/2"), true);
  assert.equal(issueNumberMatches("[nn]", "1"), false);
  assert.equal(issueNumberMatches("", "1"), false);
  assert.equal(issueNumberMatches("1", ""), false);
});

test("the database is asked for both numbering forms", () => {
  assert.equal(
    issueNumberOrFilter("17"),
    'issue_number.eq."17",issue_number.like."17 (*",issue_number.like."* (17)"'
  );
  assert.equal(issueNumberOrFilter(""), null);
  assert.equal(issueNumberOrFilter('1"),gcd_id.gt.(0'), null);
});

test("a trailing start year is split from the title", () => {
  assert.deepEqual(trailingTitleYear("uncanny x-men 2019"), { title: "uncanny x-men", year: 2019 });
  assert.deepEqual(trailingTitleYear("X-Men (1991)"), { title: "X-Men", year: 1991 });
  assert.deepEqual(trailingTitleYear("spider-man 2099"), { title: "spider-man", year: 2099 });
  assert.equal(trailingTitleYear("2019"), null);
  assert.equal(trailingTitleYear("uncanny x-men"), null);
  assert.equal(trailingTitleYear("x-men 1991 annual"), null);
});
