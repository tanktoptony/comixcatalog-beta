import test from "node:test";
import assert from "node:assert/strict";
import { buildCheckoutSessionParams, verifyPaidSession, THREE_DS_MIN_CENTS } from "./checkoutSession.js";

const order = {
  id: "order",
  listing_id: "listing",
  series_title: "Batman",
  issue_number: "1",
  condition: "NM",
  item_cents: 1000,
  shipping_cents: 250,
  total_cents: 1250,
  currency: "usd",
  livemode: false,
  checkout_expires_at: "2030-01-01T00:35:00.000Z",
  stripe_checkout_session_id: "cs_1",
  cover_path: "https://img.test/a.jpg",
  tampered_amount: 1,
};

test("checkout params are an order-only allowlist with a shorter Stripe expiry", () => {
  const now = Date.parse("2030-01-01T00:00:00.000Z");
  const params = buildCheckoutSessionParams(order, { siteUrl: "https://test", now });
  assert.equal(params.line_items[0].price_data.unit_amount, 1000);
  assert.equal(params.line_items[1].price_data.product_data.name, "Shipping");
  assert.equal(JSON.stringify(params).includes("tampered"), false);
  assert.equal(params.expires_at, Math.floor(now / 1000) + 31 * 60);
  assert.ok(params.expires_at < Date.parse(order.checkout_expires_at) / 1000);
  assert.equal(params.payment_intent_data.transfer_group, "order");
});

test("3D Secure is requested from $100 total, not below", () => {
  assert.equal(THREE_DS_MIN_CENTS, 10000);
  const small = buildCheckoutSessionParams({ ...order, total_cents: 9999 }, { siteUrl: "https://test", now: 1000 });
  assert.equal(small.payment_method_options, undefined);
  for (const total of [10000, 250000]) {
    const big = buildCheckoutSessionParams({ ...order, item_cents: total - 250, total_cents: total }, { siteUrl: "https://test", now: 1000 });
    assert.deepEqual(big.payment_method_options, { card: { request_three_d_secure: "any" } });
  }
  const shippingTipsIt = buildCheckoutSessionParams({ ...order, item_cents: 9800, shipping_cents: 500, total_cents: 10300 }, { siteUrl: "https://test", now: 1000 });
  assert.ok(shippingTipsIt.payment_method_options, "the threshold counts what the card is charged, shipping included");
});

test("shipping is omitted at zero", () => {
  const params = buildCheckoutSessionParams(
    { ...order, shipping_cents: 0 },
    { siteUrl: "https://test", now: 1000 },
  );
  assert.equal(params.line_items.length, 1);
  assert.equal(params.expires_at, 1861);
});

test("multi-book checkout has one trusted line per book plus shipping", () => {
  const params = buildCheckoutSessionParams({ ...order, item_cents: 3000, shipping_cents: 300, items: [
    { series_title: "Batman", issue_number: "1", item_cents: 1000 },
    { series_title: "Batman", issue_number: "2", item_cents: 2000 },
  ] }, { siteUrl: "https://test", now: 1000 });
  assert.deepEqual(params.line_items.map((line) => line.price_data.unit_amount), [1000, 2000, 300]);
});

test("paid session verifier rejects every mismatch", () => {
  const session = {
    id: "cs_1",
    metadata: { order_id: "order" },
    amount_total: 1250,
    currency: "usd",
    payment_status: "paid",
    livemode: false,
  };
  assert.equal(verifyPaidSession(session, order).ok, true);
  for (const [key, value] of [
    ["id", "bad"],
    ["amount_total", 3],
    ["currency", "eur"],
    ["payment_status", "unpaid"],
    ["livemode", true],
  ]) {
    assert.equal(verifyPaidSession({ ...session, [key]: value }, order).ok, false);
  }
  assert.equal(verifyPaidSession({ ...session, metadata: { order_id: "bad" } }, order).ok, false);
});
