import test from "node:test";
import assert from "node:assert/strict";
import { aliasTermsFor } from "./searchAliases.js";

const TERMS = ["amorywars", "bagonlineadventures", "goodapolloimburningstariv"];
const normalize = (value) => String(value).toLowerCase().replace(/[^a-z0-9]/g, "");

test("known aliases expand to their title terms", () => {
  assert.deepEqual(aliasTermsFor("coheed"), TERMS);
  assert.deepEqual(aliasTermsFor(normalize("Coheed and Cambria")), TERMS);
});

test("type-ahead prefixes expand only after five characters", () => {
  assert.deepEqual(aliasTermsFor("cohee"), TERMS);
  assert.deepEqual(aliasTermsFor("coh"), []);
});

test("unrelated and empty searches do not expand", () => {
  assert.deepEqual(aliasTermsFor("batman"), []);
  assert.deepEqual(aliasTermsFor(""), []);
});

import { pickSpelling, spellingKeyTag, wordSpellings } from "./searchAliases.js";

test("Dr. and Doctor search each other", () => {
  assert.deepEqual(wordSpellings("dr fate"), ["dr fate", "doctor fate"]);
  assert.deepEqual(wordSpellings("doctor strange"), ["doctor strange", "dr strange"]);
  assert.deepEqual(wordSpellings("mr miracle"), ["mr miracle", "mister miracle"]);
  assert.deepEqual(wordSpellings("mr t and the t force"), ["mr t and the t force", "mister t and the t force"]);
});

test("only whole words swap", () => {
  assert.deepEqual(wordSpellings("drax"), ["drax"]);
  assert.deepEqual(wordSpellings("dredd"), ["dredd"]);
  assert.deepEqual(wordSpellings("batman"), ["batman"]);
  assert.deepEqual(wordSpellings(""), []);
});

test("ranking follows the spelling the results use", () => {
  const compact = (value) => String(value).toLowerCase().replace(/[^a-z0-9]/g, "");
  const titles = ["Doctor Fate", "Doctor Fate", "Doctor Fate", "Dr. Fate", "Fate"];
  assert.equal(pickSpelling(["dr fate", "doctor fate"], titles, compact), "doctor fate");
  assert.equal(pickSpelling(["mister t", "mr t"], ["Mr. T and the T-Force", "Mister Miracle"], compact), "mr t");
  assert.equal(pickSpelling(["dr fate", "doctor fate"], [], compact), "dr fate");
});

test("terms with a swappable word get their own cache key", () => {
  assert.equal(spellingKeyTag("dr. fate"), "s");
  assert.equal(spellingKeyTag("Mister Miracle #1"), "s");
  assert.equal(spellingKeyTag("batman"), "");
  assert.equal(spellingKeyTag("drax"), "");
});
