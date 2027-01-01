// What Collector+ adds once memberships go on sale (Tony, 2027-01-01).
// Until MEMBERSHIP_SALES_OPEN is true nothing here limits anyone: every
// rule below answers "allowed" and the scan limit stays 100 for everyone.
//
// Once sales open, members without supporter perks (founders, Collector+,
// comped Pro, admin have them) get:
//   20 cover scans a day instead of 100,
//   the insurance PDF only if their account is older than the day sales
//     opened (the October 2026 blog post told members it was free),
//   no bulk price changes or seller sales (ending a running sale still works).
// Boxes (5 vs 500) are already limited in src/lib/boxes.js.
import { hasSupporterPerks } from "./membership.js";
import { ADMIN_ID } from "./admin.js";
import { MEMBERSHIP_SALES_OPEN, MEMBERSHIP_SALES_OPENED_AT } from "./membershipSales.js";

export const FREE_DAILY_SCANS = 20;
export const PLUS_DAILY_SCANS = 100;

const defaults = () => ({ salesOpen: MEMBERSHIP_SALES_OPEN, openedAt: MEMBERSHIP_SALES_OPENED_AT });

// Supporter perks from a profiles row (is_pro, is_founding_collector,
// membership_tier). The admin account counts, as it does for isPro.
export function perksFromProfile(profile, userId) {
  if (userId && userId === ADMIN_ID) return true;
  return hasSupporterPerks({
    isPro: profile?.is_pro,
    isFounding: profile?.is_founding_collector,
    membershipTier: profile?.membership_tier,
  });
}

export function collectorPlusLimitsOn(opts = {}) {
  const { salesOpen } = { ...defaults(), ...opts };
  return Boolean(salesOpen);
}

export function dailyScanLimit(perks, opts = {}) {
  if (!collectorPlusLimitsOn(opts) || perks) return PLUS_DAILY_SCANS;
  return FREE_DAILY_SCANS;
}

// An account created before sales opened keeps the PDF free. With no
// opening date set every account counts as older, so a flipped switch
// without a date can never take the PDF from anyone who already had it.
export function joinedBeforeSales(createdAt, opts = {}) {
  const { openedAt } = { ...defaults(), ...opts };
  const opened = openedAt ? Date.parse(openedAt) : NaN;
  if (!Number.isFinite(opened)) return true;
  const created = createdAt ? Date.parse(createdAt) : NaN;
  if (!Number.isFinite(created)) return false;
  return created < opened;
}

export function canExportPdf({ perks, createdAt } = {}, opts = {}) {
  if (!collectorPlusLimitsOn(opts) || perks) return true;
  return joinedBeforeSales(createdAt, opts);
}

export function canUseSellerTools(perks, opts = {}) {
  return !collectorPlusLimitsOn(opts) || Boolean(perks);
}

export const COLLECTOR_PLUS_REFUSALS = {
  pdf: "The insurance report comes with Collector+.",
  sellerTools: "Bulk price changes and sales come with Collector+.",
};
