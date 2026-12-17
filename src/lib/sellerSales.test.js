import assert from "node:assert/strict";
import test from "node:test";
import { bulkPricePlan, saleAudience, saleHeadline, salePriceCents, validateSale } from "./sellerSales.js";

const NOW = new Date("2026-11-20T15:00:00Z");
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("sale prices drop by the percent, in whole cents, never under $1", () => {
  assert.equal(salePriceCents(1000, 20), 800);
  assert.equal(salePriceCents(999, 15), 849);
  assert.equal(salePriceCents(110, 50), 100);
  assert.equal(salePriceCents(100, 90), 100);
});

test("a sale needs a name, a sane discount and a window", () => {
  const ok = validateSale({ name: " Black  Friday sale ", percentOff: 20, endsAt: "2026-12-01T06:00:00Z" }, NOW);
  assert.equal(ok.sale.name, "Black Friday sale");
  assert.equal(ok.sale.starts_at, NOW.toISOString());
  assert.equal(ok.startsNow, true);
  assert.equal(ok.sale.listing_ids, null);
  assert.equal(ok.sale.announce, true);

  const later = validateSale({ name: "Black Friday", percentOff: 25, startsAt: "2026-11-27T05:00:00Z", endsAt: "2026-11-30T06:00:00Z", announce: false }, NOW);
  assert.equal(later.startsNow, false);
  assert.equal(later.sale.announce, false);

  assert.match(validateSale({ percentOff: 20, endsAt: "2026-12-01" }, NOW).error, /name/);
  assert.match(validateSale({ name: "x", percentOff: 3, endsAt: "2026-12-01" }, NOW).error, /5% to 90%/);
  assert.match(validateSale({ name: "x", percentOff: 20.5, endsAt: "2026-12-01" }, NOW).error, /discount/);
  assert.match(validateSale({ name: "x", percentOff: 20 }, NOW).error, /ends/);
  assert.match(validateSale({ name: "x", percentOff: 20, endsAt: "2026-11-20T15:30:00Z" }, NOW).error, /at least an hour/);
  assert.match(validateSale({ name: "x", percentOff: 20, endsAt: "2027-02-01" }, NOW).error, /60 days/);
  assert.match(validateSale({ name: "x", percentOff: 20, startsAt: "2026-11-28", endsAt: "2026-11-27" }, NOW).error, /end after/);
  assert.match(validateSale({ name: "x", percentOff: 20, endsAt: "2026-12-01", listingIds: ["nope"] }, NOW).error, /at least one/);
  assert.deepEqual(validateSale({ name: "x", percentOff: 20, endsAt: "2026-12-01", listingIds: [ID(1), ID(1), ID(2)] }, NOW).sale.listing_ids, [ID(1), ID(2)]);
});

test("the headline names the sale, the discount and the end", () => {
  assert.equal(saleHeadline({ name: "Black Friday sale", percent_off: 20, ends_at: "2026-12-01T18:00:00Z" }), "Black Friday sale: 20% off through Dec 1");
});

test("followers and wantlisters hear once, never the seller or a block", () => {
  const audience = saleAudience({
    sellerId: "s",
    followerIds: ["a", "b", "s", "x"],
    wantlisterIds: ["b", "c", "y"],
    blockedPairs: [["s", "x"], ["y", "s"], ["a", "c"]],
  });
  assert.deepEqual(audience.sort((p, q) => p.userId.localeCompare(q.userId)), [
    { userId: "a", reason: "follower" },
    { userId: "b", reason: "wantlist" },
    { userId: "c", reason: "wantlist" },
  ]);
});

test("bulk price changes follow one rule and respect the limits", () => {
  const listings = [
    { id: "1", price_cents: 1000, shipping_cents: 400, guide: 20 },
    { id: "2", price_cents: 800, regular_price_cents: 1000, shipping_cents: 400, guide: null },
    { id: "3", price_cents: null, shipping_cents: null, guide: 5 },
    { id: "4", price_cents: 150, shipping_cents: 0, guide: 1 },
  ];
  const down = bulkPricePlan(listings, { mode: "percent", value: -10 });
  assert.deepEqual(down.changes, [{ id: "1", price_cents: 900 }, { id: "2", price_cents: 900 }, { id: "4", price_cents: 135 }]);
  assert.deepEqual(down.skipped, [{ id: "3", reason: "no price yet" }]);

  const guide = bulkPricePlan(listings, { mode: "guide", value: 90 });
  assert.deepEqual(guide.changes, [{ id: "1", price_cents: 1800 }, { id: "4", price_cents: 100 }]);
  assert.deepEqual(guide.skipped.map((s) => s.reason), ["no guide value", "needs a shipping price"]);

  const withShipping = bulkPricePlan(listings, { mode: "guide", value: 100, shipping: "4" });
  assert.deepEqual(withShipping.changes.find((c) => c.id === "3"), { id: "3", price_cents: 500, shipping_cents: 400 });

  const flat = bulkPricePlan(listings.slice(0, 1), { mode: "price", value: "$12.50" });
  assert.deepEqual(flat.changes, [{ id: "1", price_cents: 1250 }]);

  const shipOnly = bulkPricePlan(listings, { shipping: "0" });
  assert.deepEqual(shipOnly.changes.map((c) => c.id), ["1", "2", "3"]);

  assert.match(bulkPricePlan(listings, {}).error, /Choose/);
  assert.match(bulkPricePlan(listings, { mode: "percent", value: -95 }).error, /-90%/);
  assert.match(bulkPricePlan(listings, { mode: "price", value: "abc" }).error, /dollar/);
  assert.match(bulkPricePlan(listings, { shipping: "-1" }).error, /Shipping/);
});

test("browse shows the price before the sale only during a real markdown", async () => {
  const { toListing } = await import("./listingRow.js");
  const { saleTagLine } = await import("./sellerSales.js");
  const row = { id: "l", gcd_issue_id: 1, price_cents: 800, regular_price_cents: 1000, sale_name: "Black Friday sale", sale_ends_at: "2026-12-01T18:00:00Z" };
  const onSale = toListing(row, "https://x");
  assert.equal(onSale.price, 8);
  assert.equal(onSale.regularPrice, 10);
  assert.equal(saleTagLine(onSale), "Black Friday sale, ends Dec 1");
  const plain = toListing({ id: "l", gcd_issue_id: 1, price_cents: 800 }, "https://x");
  assert.equal(plain.regularPrice, null);
  assert.equal(saleTagLine(plain), null);
  // A $1 floor book whose sale price equals its price is not shown as marked down.
  assert.equal(toListing({ ...row, price_cents: 100, regular_price_cents: 100 }, "https://x").regularPrice, null);
});
