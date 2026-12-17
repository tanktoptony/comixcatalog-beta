import { test } from "node:test";
import assert from "node:assert/strict";
import {
  coverTitleAlternates,
  coverTitleHits,
  giveawayHits,
  isAskedIssue,
  mergeCoverTitleHits,
  needsCoverTitleRetry,
  withoutGiveaway,
} from "./searchCoverTitle.js";

// The titles members typed into requests for books we already had (Dec 2026).
test("cover titles retry with the name GCD files them under", () => {
  assert.ok(coverTitleAlternates("The Mighty Avengers").includes("Avengers"));
  assert.ok(coverTitleAlternates("Superman in Action Comics").includes("Action Comics"));
  assert.ok(coverTitleAlternates("Batman: Legends of the Dark Knight").includes("Legends of the Dark Knight"));
  assert.ok(coverTitleAlternates("Peter Parker, The Spectacular Spider-Man").includes("The Spectacular Spider-Man"));
  const ironMan = coverTitleAlternates("Heroes Return: The Invincible Iron Man");
  assert.ok(ironMan.includes("The Invincible Iron Man"));
  assert.ok(ironMan.includes("Iron Man"));
});

test("the most specific name is tried first", () => {
  assert.deepEqual(coverTitleAlternates("Peter Parker, The Spectacular Spider-Man").slice(0, 2), [
    "The Spectacular Spider-Man",
    "Spider-Man",
  ]);
});

test("giveaway books are looked up by their own name", () => {
  assert.equal(withoutGiveaway("Tons of Strange: Free Comic Book Day 2024"), "Tons of Strange");
  assert.equal(withoutGiveaway("Tons of Strange (Free Comic Book Day)"), "Tons of Strange");
  assert.equal(withoutGiveaway("FCBD 2023 Keenspot Spotlight"), "Keenspot Spotlight");
  assert.equal(withoutGiveaway("Uncanny X-Men"), null);
  // The giveaway name is tried on its own, never as a cover title.
  assert.ok(!coverTitleAlternates("Free Comic Book Day 2023: Uncanny Avengers").includes("Uncanny Avengers"));
});

test("the giveaway name adds only giveaway books", () => {
  const rows = [
    { id: "reg", series_title: "Uncanny Avengers", issue_number: "1" },
    { id: "tpb", series_title: "Uncanny Avengers Omnibus", issue_number: "[nn]" },
    { id: "fcbd", series_title: "Uncanny Avengers: Free Comic Book Day 2023", issue_number: "[nn]" },
  ];
  assert.deepEqual(giveawayHits(rows).map((row) => row.id), ["fcbd"]);
});

test("ordinary titles get no alternates that change their meaning", () => {
  assert.deepEqual(coverTitleAlternates("Spawn"), []);
  assert.deepEqual(coverTitleAlternates("Saga"), []);
  // One word after "in" is too little to be a title of its own.
  assert.deepEqual(coverTitleAlternates("Alice in Wonderland"), []);
  assert.deepEqual(coverTitleAlternates(""), []);
  assert.ok(coverTitleAlternates("The Amazing Spider-Man").every((title) => title !== "The Amazing Spider-Man"));
});

test("at most four alternates", () => {
  assert.ok(coverTitleAlternates("Free Comic Book Day 2024: The Mighty Peter Parker, The Spectacular Spider-Man").length <= 4);
});

test("a one-shot filed with no number counts as #1", () => {
  assert.equal(isAskedIssue("[nn]", "1"), true);
  assert.equal(isAskedIssue("[nn]", "2"), false);
  assert.equal(isAskedIssue("15", "15"), true);
  assert.equal(isAskedIssue("15", "015"), true);
  assert.equal(isAskedIssue("15", "1"), false);
  assert.equal(isAskedIssue("", "1"), false);
  assert.equal(isAskedIssue("1", null), false);
});

test("retry only when the full name missed", () => {
  assert.equal(needsCoverTitleRetry([], null), true);
  assert.equal(needsCoverTitleRetry([{ issue_number: "37" }], "15"), true);
  assert.equal(needsCoverTitleRetry([{ issue_number: "37" }, { issue_number: "15" }], "15"), false);
  assert.equal(needsCoverTitleRetry([{ issue_number: "1" }], null), false);
});

test("shorter names add only the asked-for issue, ahead of the rest", () => {
  const hits = coverTitleHits([{ id: "a", issue_number: "243" }, { id: "b", issue_number: "244" }], "243");
  assert.deepEqual(hits.map((row) => row.id), ["a"]);
  assert.deepEqual(coverTitleHits([{ id: "x" }], null).map((row) => row.id), ["x"]);
  const merged = mergeCoverTitleHits(hits, [{ id: "c" }, { id: "a" }]);
  assert.deepEqual(merged.map((row) => row.id), ["a", "c"]);
});
