import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FREE_DAILY_SCANS,
  PLUS_DAILY_SCANS,
  canExportPdf,
  canUseSellerTools,
  collectorPlusLimitsOn,
  dailyScanLimit,
  joinedBeforeSales,
  perksFromProfile,
} from "./collectorPlus.js";
import { capStatus } from "./coverScan.js";
import { ADMIN_ID } from "./admin.js";
import { MEMBERSHIP_SALES_OPEN } from "./membershipSales.js";

const closed = { salesOpen: false, openedAt: null };
const open = { salesOpen: true, openedAt: "2027-02-01T00:00:00Z" };

test("the switch in membershipSales.js decides whether limits apply", () => {
  assert.equal(collectorPlusLimitsOn(), MEMBERSHIP_SALES_OPEN);
  assert.equal(collectorPlusLimitsOn(closed), false);
  assert.equal(collectorPlusLimitsOn(open), true);
});

test("perks come from founders, Collector+, comped Pro and the admin account", () => {
  assert.equal(perksFromProfile({ is_founding_collector: true }), true);
  assert.equal(perksFromProfile({ membership_tier: "collector_plus" }), true);
  assert.equal(perksFromProfile({ is_pro: true }), true);
  assert.equal(perksFromProfile(null, ADMIN_ID), true);
  assert.equal(perksFromProfile({ membership_tier: "free" }, "someone"), false);
  assert.equal(perksFromProfile(null, "someone"), false);
});

test("while sales are closed nobody is limited", () => {
  assert.equal(dailyScanLimit(false, closed), PLUS_DAILY_SCANS);
  assert.equal(canExportPdf({ perks: false, createdAt: "2027-03-01T00:00:00Z" }, closed), true);
  assert.equal(canUseSellerTools(false, closed), true);
  assert.equal(capStatus(99, false, closed).allowed, true);
  assert.equal(capStatus(100, false, closed).allowed, false);
});

test("once sales open, free members get 20 scans and supporters 100", () => {
  assert.equal(FREE_DAILY_SCANS, 20);
  assert.equal(dailyScanLimit(false, open), 20);
  assert.equal(dailyScanLimit(true, open), 100);
  assert.deepEqual(capStatus(19, false, open), { allowed: true, used: 19, limit: 20, remaining: 1 });
  assert.equal(capStatus(20, false, open).allowed, false);
  assert.equal(capStatus(20, true, open).allowed, true);
});

test("the insurance PDF stays free for accounts from before sales opened", () => {
  assert.equal(canExportPdf({ perks: false, createdAt: "2026-11-05T12:00:00Z" }, open), true);
  assert.equal(canExportPdf({ perks: false, createdAt: "2027-02-01T00:00:00Z" }, open), false);
  assert.equal(canExportPdf({ perks: false, createdAt: "2027-03-01T00:00:00Z" }, open), false);
  assert.equal(canExportPdf({ perks: true, createdAt: "2027-03-01T00:00:00Z" }, open), true);
  // An account with no sign-up time can't show it is older.
  assert.equal(canExportPdf({ perks: false, createdAt: null }, open), false);
});

test("a switch flipped without an opening date takes the PDF from no one", () => {
  assert.equal(joinedBeforeSales("2027-05-01T00:00:00Z", { salesOpen: true, openedAt: null }), true);
  assert.equal(canExportPdf({ perks: false, createdAt: "2027-05-01T00:00:00Z" }, { salesOpen: true, openedAt: null }), true);
});

test("seller tools need supporter perks once sales open", () => {
  assert.equal(canUseSellerTools(false, open), false);
  assert.equal(canUseSellerTools(true, open), true);
});
