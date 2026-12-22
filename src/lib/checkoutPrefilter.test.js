import test from "node:test";
import assert from "node:assert/strict";
import { checkoutCandidates, sellerReadyForCheckout } from "./checkoutPrefilter.js";

const ready = { user_id: "s1", charges_enabled: true, details_submitted: true, tier: "established" };

test("only a seller who finished Stripe setup and isn't restricted is ready", () => {
  assert.equal(sellerReadyForCheckout(ready), true);
  assert.equal(sellerReadyForCheckout({ ...ready, tier: "new" }), true);
  assert.equal(sellerReadyForCheckout(null), false);
  assert.equal(sellerReadyForCheckout({ ...ready, charges_enabled: false }), false);
  assert.equal(sellerReadyForCheckout({ ...ready, details_submitted: false }), false);
  assert.equal(sellerReadyForCheckout({ ...ready, tier: "limited" }), false);
  assert.equal(sellerReadyForCheckout({ ...ready, tier: "suspended" }), false);
});

test("the RPC is asked only about priced listings from ready sellers", () => {
  const listings = [
    { id: "a", sellerId: "s1", price: 10 },
    { id: "b", sellerId: "s1", price: null },
    { id: "c", sellerId: "s2", price: 12 },
    { id: "d", sellerId: "s3", price: 8 },
  ];
  const accounts = [ready, { user_id: "s2", charges_enabled: false, details_submitted: true, tier: "new" }];
  assert.deepEqual(checkoutCandidates(listings, accounts).map((l) => l.id), ["a"]);
});

test("a failed seller read sends every priced listing to the RPC, as before", () => {
  const listings = [{ id: "a", sellerId: "s1", price: 10 }, { id: "b", sellerId: "s2", price: null }];
  assert.deepEqual(checkoutCandidates(listings, null).map((l) => l.id), ["a"]);
});
