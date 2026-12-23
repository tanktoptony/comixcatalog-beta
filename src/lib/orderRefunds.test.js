import assert from "node:assert/strict";
import test from "node:test";
import { RefundPersistenceError, refundOrder } from "./orderRefunds.js";

function setup({ transferred = false, dbError = null } = {}) {
  const calls = [];
  const stripe = {
    refunds: { create: async (args, options) => { calls.push(["refund", args, options]); return { id: "re_1" }; } },
    transfers: { createReversal: async (...args) => { calls.push(["reversal", ...args]); return { id: "trr_1" }; } },
  };
  const db = { rpc: async (name, args) => {
    calls.push(["rpc", name, args]);
    if (dbError && name === "order_record_refund") return { data: null, error: dbError };
    if (name === "mkt_prepare_transfer_reversal") return { data: transferred ? { id: "rev_1", status: "pending", amount_cents: 100, transfer_id: "tr_1" } : { id: "rev_1", status: "succeeded", amount_cents: 0 }, error: null };
    if (name === "mkt_complete_transfer_reversal") return { data: { id: "rev_1", status: "succeeded" }, error: null };
    return { data: { status: "refunded" }, error: null };
  } };
  const order = { id: "order-1", total_cents: 1000, refunded_cents: 100, seller_net_cents: 800, stripe_payment_intent_id: "pi_1", stripe_transfer_id: transferred ? "tr_1" : null };
  return { calls, stripe, db, order };
}

test("refund bounds are rejected before Stripe", async () => {
  const value = setup();
  await assert.rejects(() => refundOrder({ ...value, amountCents: 0, reason: "reason", actorId: null, actorRole: "admin", notifyAdmin: async () => {} }), RangeError);
  await assert.rejects(() => refundOrder({ ...value, amountCents: 901, reason: "reason", actorId: null, actorRole: "admin", notifyAdmin: async () => {} }), RangeError);
  assert.equal(value.calls.length, 0);
});

test("reversal happens only after transfer and keys are stable", async () => {
  const first = setup({ transferred: true });
  await refundOrder({ ...first, amountCents: 200, reason: "Admin reason", actorId: null, actorRole: "admin", notifyAdmin: async () => {} });
  assert.equal(first.calls[0][2].idempotencyKey, "refund-order-1-100-200");
  const reversal = first.calls.find(([kind]) => kind === "reversal");
  assert.equal(reversal[2].amount, 100);
  assert.equal(reversal[3].idempotencyKey, "transfer-reversal-order-1-refund-re_1-100");
  const second = setup();
  await refundOrder({ ...second, amountCents: 200, reason: "Admin reason", actorId: null, actorRole: "admin", notifyAdmin: async () => {} });
  assert.equal(second.calls.some(([kind]) => kind === "reversal"), false);
  assert.equal(second.calls[0][2].idempotencyKey, first.calls[0][2].idempotencyKey);
});

test("database failure after Stripe alerts and throws a typed error", async () => {
  const value = setup({ dbError: new Error("db down") });
  const notices = [];
  await assert.rejects(() => refundOrder({ ...value, amountCents: 200, reason: "Admin reason", actorId: null, actorRole: "admin", notifyAdmin: async (text) => notices.push(text) }), RefundPersistenceError);
  assert.equal(notices.length, 1);
});
