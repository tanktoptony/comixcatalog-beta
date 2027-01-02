import { test } from "node:test";
import assert from "node:assert/strict";
import { completesAt, orderProgress } from "./orderProgress.js";

const base = { role: "buyer", seller_username: "tanktop__", buyer_username: "test_tony", paid_at: "2027-01-02T15:25:42Z", ship_by_at: "2027-01-07T05:59:59Z" };

test("a delivered order completes three days after delivery", () => {
  assert.equal(completesAt({ delivered_at: "2027-01-02T15:54:49.000Z" }), "2027-01-05T15:54:49.000Z");
  assert.equal(completesAt({ delivered_at: "2027-01-02T15:54:49Z", completed_at: "2027-01-04T00:00:00Z" }), "2027-01-04T00:00:00Z");
  assert.equal(completesAt({}), null);
});

test("delivered orders say when feedback opens, for both sides", () => {
  const order = { ...base, status: "delivered", shipped_at: "2027-01-02T15:48:59Z", delivered_at: "2027-01-02T15:54:49Z" };
  const buyer = orderProgress(order);
  assert.match(buyer.next, /completes .*Jan 5.*rate each other/);
  assert.doesNotMatch(buyer.next, /payout/);
  assert.equal(buyer.feedbackOpensAt, "2027-01-05T15:54:49.000Z");
  assert.deepEqual(buyer.steps.map((step) => [step.key, step.done, step.current]), [["paid", true, false], ["shipped", true, false], ["delivered", true, true], ["completed", false, false]]);
  assert.match(orderProgress({ ...order, role: "seller" }).next, /payout/);
});

test("paid orders name the ship-by date and who acts", () => {
  assert.match(orderProgress({ ...base, status: "paid" }).next, /^@tanktop__ ships by/);
  assert.match(orderProgress({ ...base, status: "paid", role: "seller" }).next, /^Ship by .*mark it shipped/);
});

test("stopped orders have no step tracker", () => {
  for (const status of ["cancelled", "refunded", "disputed"]) assert.equal(orderProgress({ ...base, status }).steps, null);
});
