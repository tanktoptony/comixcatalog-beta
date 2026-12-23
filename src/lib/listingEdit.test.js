import { test } from "node:test";
import assert from "node:assert/strict";
import { SHIPPING_NEEDED, shippingError, toCents, validateListingEdit } from "./listingEdit.js";

test("dollar strings become cents", () => {
  assert.equal(toCents("25"), 2500);
  assert.equal(toCents("$1,250.50"), 125050);
  assert.equal(toCents(4.5), 450);
  assert.equal(toCents(""), null);
  assert.equal(toCents(null), null);
  assert.ok(Number.isNaN(toCents("twenty")));
  assert.ok(Number.isNaN(toCents("1.999")));
  assert.ok(Number.isNaN(toCents("-5")));
});

test("an estimate can never become the listing price without seller input", () => {
  const result = validateListingEdit({ price: "", estValue: 85, auto_market_value: 85 });
  assert.equal(result.patch.price_cents, null);
  assert.equal("estValue" in result.patch, false);
  assert.equal("auto_market_value" in result.patch, false);
});

test("a full edit passes and only known fields go through", () => {
  const r = validateListingEdit({ price: "40", shipping: "5", acceptsOffers: true, conditionNotes: "  Light spine stress.  ", signed: true, seller_id: "x", status: "sold" });
  assert.deepEqual(r.patch, { price_cents: 4000, shipping_cents: 500, accepts_offers: true, signed: true, condition_notes: "Light spine stress." });
});

test("limits match the table's checks", () => {
  assert.match(validateListingEdit({ price: "0.50" }).error, /between \$1/);
  assert.match(validateListingEdit({ price: "100000.01" }).error, /between/);
  assert.equal(validateListingEdit({ price: "100000" }).patch.price_cents, 10000000);
  assert.match(validateListingEdit({ shipping: "1000.01" }).error, /more than/);
  assert.equal(validateListingEdit({ shipping: "0" }).patch.shipping_cents, 0);
  assert.match(validateListingEdit({ conditionNotes: "x".repeat(2001) }).error, /2,000/);
  assert.match(validateListingEdit({ price: "abc" }).error, /dollar amount/);
});

test("clearing a price is fine, unless offers are off too", () => {
  assert.equal(validateListingEdit({ price: "" }).patch.price_cents, null);
  assert.match(validateListingEdit({ price: "", acceptsOffers: false }).error, /make an offer/);
  assert.equal(validateListingEdit({ price: "30", acceptsOffers: false }).patch.accepts_offers, false);
  assert.equal(validateListingEdit({ conditionNotes: "   " }).patch.condition_notes, null);
  assert.match(validateListingEdit({}).error, /Nothing/);
  assert.match(validateListingEdit(null).error, /Nothing/);
});

test("condition must be one of the raw grades, and blank clears it", () => {
  assert.deepEqual(validateListingEdit({ condition: "Very Fine" }).patch, { condition: "Very Fine" });
  assert.deepEqual(validateListingEdit({ condition: "" }).patch, { condition: null });
  assert.match(validateListingEdit({ condition: "Pristine" }).error, /Pick a condition/);
});

test("defect checklist accepts known ids, de-duplicates and allows null", () => {
  assert.deepEqual(validateListingEdit({ defects: ["creases", "creases", "odor"] }).patch.defects, ["creases", "odor"]);
  assert.deepEqual(validateListingEdit({ defects: null }).patch.defects, null);
  assert.match(validateListingEdit({ defects: ["made_up"] }).error, /recognized/);
});

test("a priced listing needs shipping, and 0 counts", () => {
  const unpriced = { price_cents: null, shipping_cents: null };
  assert.equal(shippingError({ price_cents: 405 }, unpriced), SHIPPING_NEEDED);
  assert.equal(shippingError({ price_cents: 405, shipping_cents: null }, unpriced), SHIPPING_NEEDED);
  assert.equal(shippingError({ price_cents: 405, shipping_cents: 0 }, unpriced), null);
  assert.equal(shippingError({ price_cents: 405 }, { price_cents: null, shipping_cents: 500 }), null);
  // Offers only: no price, no shipping needed.
  assert.equal(shippingError({ price_cents: null, shipping_cents: null }, unpriced), null);
});

test("listings priced before the rule stay editable but can't lose shipping", () => {
  const old = { price_cents: 405, shipping_cents: null };
  assert.equal(shippingError({ condition_notes: "Spine tick" }, old), null);
  assert.equal(shippingError({ price_cents: 500 }, old), null);
  assert.equal(shippingError({ price_cents: 500, shipping_cents: null }, old), SHIPPING_NEEDED);
  assert.equal(shippingError({ shipping_cents: null }, { price_cents: 405, shipping_cents: 500 }), SHIPPING_NEEDED);
});
