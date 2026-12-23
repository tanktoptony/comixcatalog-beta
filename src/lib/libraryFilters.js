// Library navigation: the A to Z jump bar and the Decade and Grade filters
// (Dec 22, 2026, Tony: "alpha navigation up top, with filters below").
//
// Titles file under their first word after a leading "The", the way a comic
// shop racks them: The Amazing Spider-Man is under A, not T.

export const JUMP_LETTERS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

export function titleSortKey(title) {
  return String(title || "")
    .trim()
    .toLowerCase()
    .replace(/^the\s+/, "");
}

// "A" to "Z", or "#" for a title starting with a digit or symbol.
export function jumpLetter(title) {
  const first = titleSortKey(title).charAt(0).toUpperCase();
  return first >= "A" && first <= "Z" ? first : "#";
}

// Letter -> index of its first entry, in the order given.
export function firstIndexByLetter(titles) {
  const out = new Map();
  titles.forEach((title, index) => {
    const letter = jumpLetter(title);
    if (!out.has(letter)) out.set(letter, index);
  });
  return out;
}

// 1987 -> 1980. Null for no year.
export function decadeOf(year) {
  const n = Number(year);
  if (!Number.isFinite(n) || n < 1800 || n > 2200) return null;
  return Math.floor(n / 10) * 10;
}

export function decadeLabel(decade) {
  return decade == null ? "No year" : `${decade}s`;
}

// "slab" (in a CGC/CBCS/PGX slab), "raw" (graded by the owner, not slabbed)
// or "none" (no grade recorded).
export const GRADE_KINDS = [
  ["slab", "Slabbed"],
  ["raw", "Raw, graded"],
  ["none", "No grade yet"],
];

export function gradeKind(copy) {
  if (!copy) return "none";
  if (String(copy.slab_company || "").trim()) return "slab";
  const n = Number(copy.grade_numeric);
  if ((copy.grade_numeric != null && copy.grade_numeric !== "" && Number.isFinite(n) && n > 0) || String(copy.condition || "").trim()) return "raw";
  return "none";
}

export function gradeKindLabel(kind) {
  return GRADE_KINDS.find(([value]) => value === kind)?.[1] ?? "Any grade";
}

// Decades present, newest first, with counts. "none" last.
export function decadeCounts(years) {
  const counts = new Map();
  for (const year of years) {
    const decade = decadeOf(year);
    const key = decade == null ? "none" : String(decade);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a === "none" ? 1 : b === "none" ? -1 : Number(b) - Number(a)))
    .map(([value, count]) => ({ value, count, label: value === "none" ? "No year" : decadeLabel(Number(value)) }));
}

// Does a book's year fall in the picked decade ("1980" or "none")?
export function inDecade(year, decadeFilter) {
  if (!decadeFilter || decadeFilter === "all") return true;
  const decade = decadeOf(year);
  return decadeFilter === "none" ? decade == null : decade === Number(decadeFilter);
}
