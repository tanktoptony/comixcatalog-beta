import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FOUNDING_MEMBERSHIP_COPY,
  MEMBERSHIP_SALES_OPEN,
  MEMBERSHIP_SALES_OPENED_AT,
  membershipMenuLink,
} from "./membershipSales.js";

test("closed sales hide the upgrade link from a free member", () => {
  assert.equal(membershipMenuLink({ salesOpen: false }), null);
});

test("closed sales keep membership management for a paid member", () => {
  assert.deepEqual(
    membershipMenuLink({ membershipTier: "collector_plus", salesOpen: false }),
    { href: "/account", label: "Manage membership" },
  );
});

test("founding membership copy has no paid price or old tier name", () => {
  const copy = JSON.stringify(FOUNDING_MEMBERSHIP_COPY);
  // Collector+ is the paid tier's name (Tony, 2027-01-01); founders get it free.
  assert.doesNotMatch(copy, /Collector Pro/i);
  assert.doesNotMatch(copy, /[$£€]|\b(?:price|costs?|per month|per year)\b/i);
});

test("founding membership copy includes every lifetime perk", () => {
  const copy = JSON.stringify(FOUNDING_MEMBERSHIP_COPY);
  assert.match(copy, /free lifetime Collector\+ membership/i);
  assert.match(copy, /numbered Founding Collector badge/i);
  assert.match(copy, /name on the wall/i);
  assert.match(copy, /Sell for 5% for life.*Everyone else pays 8%\./);
});

test("opening sales needs the opening date, so older accounts keep the PDF", () => {
  if (!MEMBERSHIP_SALES_OPEN) return;
  assert.ok(Number.isFinite(Date.parse(MEMBERSHIP_SALES_OPENED_AT ?? "")), "set MEMBERSHIP_SALES_OPENED_AT when MEMBERSHIP_SALES_OPEN is true");
});
