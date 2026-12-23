import test from "node:test";
import assert from "node:assert/strict";
import {
  JUMP_LETTERS,
  decadeCounts,
  decadeOf,
  firstIndexByLetter,
  gradeKind,
  inDecade,
  jumpLetter,
  titleSortKey,
} from "./libraryFilters.js";

test("a leading The is ignored, the way shops rack them", () => {
  assert.equal(titleSortKey("The Amazing Spider-Man"), "amazing spider-man");
  assert.equal(jumpLetter("The Amazing Spider-Man"), "A");
  assert.equal(jumpLetter("Thor"), "T");
  assert.equal(jumpLetter("Theater of Fear"), "T");
  assert.equal(jumpLetter("  the   Flash"), "F");
});

test("digits and symbols file under #", () => {
  assert.equal(jumpLetter("100 Bullets"), "#");
  assert.equal(jumpLetter("'Mazing Man"), "#");
  assert.equal(jumpLetter(""), "#");
  assert.equal(JUMP_LETTERS[0], "#");
  assert.equal(JUMP_LETTERS.length, 27);
});

test("each letter jumps to its first book in the list's own order", () => {
  const titles = ["100 Bullets", "The Amazing Spider-Man", "Avengers", "Batman", "The Flash"];
  const map = firstIndexByLetter(titles);
  assert.equal(map.get("#"), 0);
  assert.equal(map.get("A"), 1);
  assert.equal(map.get("B"), 3);
  assert.equal(map.get("F"), 4);
  assert.equal(map.has("C"), false);
});

test("decades", () => {
  assert.equal(decadeOf(1987), 1980);
  assert.equal(decadeOf("2001"), 2000);
  assert.equal(decadeOf(null), null);
  assert.equal(decadeOf(""), null);
  assert.deepEqual(
    decadeCounts([1963, 1988, 1981, null, 2024]).map((d) => [d.value, d.count, d.label]),
    [["2020", 1, "2020s"], ["1980", 2, "1980s"], ["1960", 1, "1960s"], ["none", 1, "No year"]]
  );
  assert.equal(inDecade(1984, "1980"), true);
  assert.equal(inDecade(1990, "1980"), false);
  assert.equal(inDecade(null, "none"), true);
  assert.equal(inDecade(1990, "none"), false);
  assert.equal(inDecade(1990, "all"), true);
});

test("grade kinds", () => {
  assert.equal(gradeKind({ slab_company: "CGC", grade_numeric: 9.8 }), "slab");
  assert.equal(gradeKind({ grade_numeric: 6.5 }), "raw");
  assert.equal(gradeKind({ condition: "VF" }), "raw");
  assert.equal(gradeKind({ grade_numeric: null, condition: "" }), "none");
  assert.equal(gradeKind({ grade_numeric: 0 }), "none");
  assert.equal(gradeKind(null), "none");
});
