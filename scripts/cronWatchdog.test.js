import test from "node:test";
import assert from "node:assert/strict";

process.env.CRON_WATCHDOG_TEST = "1";
await import("./cronWatchdog.js");
const { lastDueSlot, overdueReason, WATCHED } = globalThis.cronWatchdog;

const reels = WATCHED.find((w) => w.file === "ig-reels.yml");
const t = (iso) => Date.parse(iso);

test("Monday 16:00 slot is due once its grace has passed", () => {
  // 2026-12-07 is a Monday.
  assert.equal(lastDueSlot(reels.slots, t("2026-12-07T17:00:00Z")), t("2026-12-05T16:00:00Z"));
  assert.equal(lastDueSlot(reels.slots, t("2026-12-07T18:00:00Z")), t("2026-12-07T16:00:00Z"));
});

test("Tuesday still points at Monday's slot", () => {
  assert.equal(lastDueSlot(reels.slots, t("2026-12-08T12:00:00Z")), t("2026-12-07T16:00:00Z"));
});

test("a missed slot is overdue long before 96 hours", () => {
  const lastSuccess = t("2026-12-05T22:39:00Z"); // Saturday's late run
  assert.equal(overdueReason(reels, lastSuccess, t("2026-12-07T12:00:00Z")), null);
  assert.match(overdueReason(reels, lastSuccess, t("2026-12-07T18:00:00Z")), /2026-12-07T16:00Z slot/);
});

test("a success after the slot is current", () => {
  assert.equal(overdueReason(reels, t("2026-12-07T16:02:00Z"), t("2026-12-07T18:00:00Z")), null);
  // A late scheduled run (after the slot) also counts.
  assert.equal(overdueReason(reels, t("2026-12-07T22:39:00Z"), t("2026-12-08T00:00:00Z")), null);
});

test("never run is overdue; jobs without slots keep the age check", () => {
  assert.match(overdueReason(reels, null, t("2026-12-07T12:00:00Z")), /never/);
  const plain = { maxAgeHours: 26 };
  assert.equal(overdueReason(plain, t("2026-12-07T00:00:00Z"), t("2026-12-08T01:00:00Z")), null);
  assert.match(overdueReason(plain, t("2026-12-07T00:00:00Z"), t("2026-12-08T03:00:00Z")), /over 26h/);
});
