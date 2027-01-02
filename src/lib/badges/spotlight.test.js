import { test } from "node:test";
import assert from "node:assert/strict";
import { nextPatch, rarestPatch } from "./spotlight.js";

const catalog = [
  { id: "first-issue", group: "Milestones" },
  { id: "ten-spot", group: "Milestones" },
  { id: "key-holder", group: "Keys" },
  { id: "founding-collector", group: "Founding" },
  { id: "zero-hour", group: "Secret", secret: true },
];

test("the next patch is the locked one closest to done", () => {
  const progress = {
    "first-issue": { earned: true, progress: 1, target: 1 },
    "ten-spot": { earned: false, progress: 6, target: 10 },
    "key-holder": { earned: false, progress: 8, target: 10 },
    "founding-collector": { earned: false, progress: 0, target: 1 },
    "zero-hour": { earned: false, progress: 0, target: 1 },
  };
  const next = nextPatch(catalog, progress);
  assert.equal(next.badge.id, "key-holder");
  assert.equal(next.left, 2);
});

test("a new member is pointed at the first milestone, never a secret or the founding pass", () => {
  const progress = Object.fromEntries(catalog.map((badge) => [badge.id, { earned: false, progress: 0, target: 1 }]));
  assert.equal(nextPatch(catalog, progress).badge.id, "first-issue");
  const onlyHidden = { "founding-collector": { earned: false, progress: 0, target: 1 }, "zero-hour": { earned: false, progress: 0, target: 1 } };
  assert.equal(nextPatch(catalog, onlyHidden), null);
});

test("the rarest patch is the earned one the fewest collectors hold", () => {
  const rare = rarestPatch(catalog, ["first-issue", "key-holder", "founding-collector"], { "first-issue": 80, "key-holder": 4, "founding-collector": 1 });
  assert.equal(rare.badge.id, "key-holder");
  assert.equal(rarestPatch(catalog, [], {}), null);
});
