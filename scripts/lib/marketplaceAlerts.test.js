import test from "node:test";
import assert from "node:assert/strict";
import { alertMessage, alertPlan, previousSuccessfulRunAt, runStuckPaymentAlerts, stuckItems } from "./marketplaceAlerts.js";

const NOW = Date.parse("2026-12-28T20:00:00Z");
const ago = (hours) => new Date(NOW - hours * 3600_000).toISOString();

test("stuckItems flags each kind only past its grace period", () => {
  const items = stuckItems({
    events: [
      { id: "evt_old", type: "charge.refunded", received_at: ago(2), processed_at: null, last_error: "illegal transition" },
      { id: "evt_new", type: "charge.succeeded", received_at: ago(0.1), processed_at: null },
      { id: "evt_done", type: "x", received_at: ago(5), processed_at: ago(4.9) },
    ],
    refunds: [
      { id: "r1", order_id: "o1", amount_cents: 1250, status: "failed", updated_at: ago(3) },
      { id: "r2", order_id: "o2", amount_cents: 500, status: "pending", created_at: ago(2) },
      { id: "r3", order_id: "o3", amount_cents: 500, status: "pending", created_at: ago(0.5) },
    ],
    reversals: [
      { id: "v1", order_id: "o4", amount_cents: 900, status: "failed", attempts: 2, error: "insufficient funds", last_attempt_at: ago(1) },
      { id: "v2", order_id: "o5", amount_cents: 900, status: "pending", created_at: ago(0.2) },
    ],
    payoutsDue: [
      { id: "o6", completed_at: ago(30) },
      { id: "o7", completed_at: ago(2) },
    ],
    orders: [
      { id: "o8", status: "paid", paid_at: ago(3), stripe_charge_id: null },
      { id: "o9", status: "paid", paid_at: ago(3), stripe_charge_id: "ch_1" },
      { id: "o10", status: "awaiting_payment", checkout_expires_at: ago(2) },
      { id: "o11", status: "awaiting_payment", checkout_expires_at: ago(0.5) },
    ],
  }, NOW);
  assert.deepEqual(items.map((i) => i.key).sort(), ["charge:o8", "checkout:o10", "event:evt_old", "payout:o6", "refund:r1", "refund:r2", "reversal:v1"].sort());
  const reversal = items.find((i) => i.key === "reversal:v1");
  assert.match(reversal.text, /\$9\.00 from the seller failed on order o4 \(try 2: insufficient funds\)/);
  assert.match(items.find((i) => i.key === "event:evt_old").text, /never processed: illegal transition/);
});

test("alertPlan sends only what became stuck since the last run, plus a daily list on a new UTC day", () => {
  const items = [
    { key: "a", stuckAt: Date.parse("2026-12-28T10:00:00Z"), text: "old" },
    { key: "b", stuckAt: Date.parse("2026-12-28T19:00:00Z"), text: "new" },
  ];
  const sameDay = alertPlan(items, { previousRunAt: Date.parse("2026-12-28T18:00:00Z"), now: NOW });
  assert.deepEqual(sameDay.fresh.map((i) => i.key), ["b"]);
  assert.deepEqual(sameDay.still, []);
  const newDay = alertPlan(items, { previousRunAt: Date.parse("2026-12-27T23:00:00Z"), now: Date.parse("2026-12-28T03:00:00Z") });
  assert.equal(newDay.daily, true);
  assert.deepEqual(newDay.fresh.map((i) => i.key), ["a", "b"]);
  assert.deepEqual(newDay.still, []);
  const quietDay = alertPlan([{ ...items[0], stuckAt: Date.parse("2026-12-27T10:00:00Z") }], { previousRunAt: Date.parse("2026-12-27T23:00:00Z"), now: Date.parse("2026-12-28T11:00:00Z") });
  assert.deepEqual(quietDay.fresh, []);
  assert.deepEqual(quietDay.still.map((i) => i.key), ["a"]);
  assert.deepEqual(alertPlan(items, { previousRunAt: NaN, now: NOW }), { fresh: [], still: [], daily: false });
});

test("alertMessage is null when nothing is stuck and counts what is", () => {
  assert.equal(alertMessage({ fresh: [], still: [] }), null);
  const one = alertMessage({ fresh: [{ text: "x" }], still: [] });
  assert.equal(one.subject, "Marketplace: 1 payment needs a look");
  const two = alertMessage({ fresh: [{ text: "x" }], still: [{ text: "y" }] });
  assert.equal(two.subject, "Marketplace: 2 payments need a look");
  assert.match(two.text, /New since the last check:\n- x\n\nStill stuck \(daily reminder\):\n- y/);
});

test("previousSuccessfulRunAt skips the current run", async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ workflow_runs: [
    { id: 5, run_started_at: "2026-12-28T19:50:00Z" },
    { id: 4, run_started_at: "2026-12-28T14:00:00Z" },
  ] }) });
  assert.equal(await previousSuccessfulRunAt({ fetchImpl, repo: "o/r", token: "t", currentRunId: "5" }), Date.parse("2026-12-28T14:00:00Z"));
  assert.ok(Number.isNaN(await previousSuccessfulRunAt({ fetchImpl, repo: "", token: "t" })));
});

function fakeDb(tables) {
  const chain = (rows) => {
    const q = { select: () => q, is: () => q, eq: () => q, in: () => q, or: () => q, limit: () => Promise.resolve({ data: rows, error: null }) };
    return q;
  };
  return {
    rpc: async (name) => (name === "mkt_checkout_livemode" ? { data: true, error: null } : { data: tables.payoutsDue || [], error: null }),
    from: (table) => chain(tables[table] || []),
  };
}

test("runStuckPaymentAlerts emails new items only when applying", async () => {
  const db = fakeDb({ order_refunds: [{ id: "r1", order_id: "o1", amount_cents: 100, status: "failed", updated_at: ago(0.5) }] });
  const fetchImpl = async () => ({ ok: true, json: async () => ({ workflow_runs: [{ id: 1, run_started_at: ago(4) }] }) });
  const sent = [];
  const env = { GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t", GITHUB_RUN_ID: "2" };
  const log = () => {};
  const dry = await runStuckPaymentAlerts({ db, notifyAdmin: async (...a) => sent.push(a), env, fetchImpl, now: NOW, apply: false, log });
  assert.deepEqual([dry.stuck, sent.length], [1, 0]);
  const live = await runStuckPaymentAlerts({ db, notifyAdmin: async (...a) => sent.push(a), env, fetchImpl, now: NOW, apply: true, log });
  assert.equal(live.sent, true);
  assert.equal(sent[0][1], "Marketplace: 1 payment needs a look");
  const quiet = await runStuckPaymentAlerts({ db: fakeDb({}), notifyAdmin: async (...a) => sent.push(a), env, fetchImpl, now: NOW, apply: true, log });
  assert.deepEqual([quiet.sent, sent.length], [false, 1]);
});
