import test from "node:test";
import assert from "node:assert/strict";
import { payoutScheduleParams, runMarketplaceSweep } from "./marketplaceSweep.js";

function dbFor({ expired = [], paid = [], due = [], dbSweep = {}, payoutAmounts = {}, schedules = [] }) {
  const calls = [];
  const transferred = new Set();
  const lateMarked = new Set();
  return {
    calls,
    auth: { admin: { getUserById: async () => ({ data: { user: { email: "collector@example.com" } }, error: null }) } },
    from: (table) => table === "orders" ? (() => {
      let kind = "expired";
      const query = {
        in: (field, values) => { if (field === "status" && values.includes("paid")) kind = "paid"; return query; },
        lt: () => { kind = "expired"; return query; },
        lte: () => { kind = "paid"; return query; },
        gt: () => query,
        order: () => query,
        limit: async () => ({ data: kind === "paid" ? paid : expired, error: null }),
        eq: (field, value) => {
          if (field === "status") kind = "reminders";
          return {
            maybeSingle: async () => ({ data: expired.find((order) => order.id === value), error: null }),
            gte: () => ({ lte: () => ({ limit: async () => ({ data: [], error: null }) }) }),
          };
        },
      };
      return { select: () => query };
    })() : table === "order_feedback" ? {
      select: () => ({ eq: async () => ({ data: [], error: null }) }),
    } : table === "messages" ? {
      insert: async () => ({ error: null }),
    } : {
      select: () => ({
        eq: () => ({ single: async () => ({ data: { stripe_account_id: "acct" }, error: null }) }),
      }),
    },
    rpc: async (name, args) => {
      calls.push([name, args]);
      return {
        data: name === "mkt_sellers_needing_payout_schedule"
          ? schedules
          : name === "mkt_payout_due"
          ? due.filter((order) => !transferred.has(order.id))
          : name === "mkt_order_payout_due"
            ? (transferred.has(args.p_order) ? 0 : payoutAmounts[args.p_order] ?? 0)
            : name === "order_sweep_db" ? dbSweep
              : name === "mkt_feedback_sweep" ? 0
                : name === "order_mark_transferred" ? (transferred.add(args.p_order), {})
                  : name === "mkt_mark_order_late"
                    ? (lateMarked.has(args.p_order) ? null : (lateMarked.add(args.p_order), paid.find((order) => order.id === args.p_order) || null))
                    : name === "mkt_restrict_seller_on_ship_failure" ? null
                    : name === "mkt_claim_order_email" ? true : null,
        error: null,
      };
    },
  };
}

test("refunded payouts skip and one failed transfer does not stop another", async () => {
  const due = [
    { id: "r", refunded_cents: 1 },
    { id: "a", refunded_cents: 0, seller_id: "s", seller_net_cents: 10, stripe_charge_id: "ch" },
    { id: "b", refunded_cents: 0, seller_id: "s", seller_net_cents: 20, stripe_charge_id: "ch2" },
  ];
  const db = dbFor({ due, payoutAmounts: { r: 0, a: 10, b: 20 } });
  const seen = [];
  const stripe = {
    transfers: {
      create: async (params) => {
        seen.push(params.metadata.order_id);
        if (params.metadata.order_id === "a") throw new Error("fail");
        return { id: "tr" };
      },
    },
  };
  const summary = await runMarketplaceSweep({ db, stripe, notifyAdmin: async () => {}, log: () => {} });
  assert.deepEqual(seen, ["a", "b"]);
  assert.equal(summary.skippedRefunded, 1);
  assert.equal(summary.transferred, 1);
  assert.equal(summary.errors, 1);
});

test("a payout transfer is the remainder and a second sweep is a no-op", async () => {
  const due = [{ id: "partial", refunded_cents: 300, seller_id: "s", seller_net_cents: 941, stripe_charge_id: "ch" }];
  const db = dbFor({ due, payoutAmounts: { partial: 641 } });
  const transfers = [];
  const stripe = { transfers: { create: async (params, options) => { transfers.push({ params, options }); return { id: "tr_partial" }; } } };
  const options = { db, stripe, notifyAdmin: async () => {}, log: () => {} };
  const first = await runMarketplaceSweep(options);
  const second = await runMarketplaceSweep(options);
  assert.equal(first.transferred, 1);
  assert.equal(second.transferred, 0);
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].params.amount, 641);
  assert.equal(transfers[0].params.source_transaction, "ch");
  assert.equal(transfers[0].options.idempotencyKey, "transfer-partial-641-first");
  assert.ok(db.calls.some(([name, args]) => name === "order_mark_transferred" && args.p_order === "partial"));
});

test("a repayment idempotency key includes the previous transfer id", async () => {
  const order = { id: "won", refunded_cents: 0, seller_id: "s", seller_net_cents: 641, stripe_charge_id: "ch", stripe_transfer_id: "tr_first" };
  const db = dbFor({ due: [order], payoutAmounts: { won: 641 } });
  const transfers = [];
  const stripe = { transfers: { create: async (params, options) => { transfers.push({ params, options }); return { id: "tr_second" }; } } };
  await runMarketplaceSweep({ db, stripe, notifyAdmin: async () => {}, log: () => {} });
  assert.equal(transfers[0].options.idempotencyKey, "transfer-won-641-tr_first");
});

test("a paid order with no tracking is refunded after the one-day grace period", async () => {
  const order = {
    id: "late",
    status: "paid",
    seller_id: "seller",
    buyer_id: "buyer",
    series_title: "Saga",
    issue_number: "1",
    ship_by_at: "2026-12-03T23:00:00.000Z",
    total_cents: 1000,
    refunded_cents: 0,
    stripe_payment_intent_id: "pi_late",
  };
  const db = dbFor({ paid: [order] });
  const refunds = [];
  const sent = [];
  const stripe = {
    refunds: { create: async (params) => { refunds.push(params); return { id: "re_late" }; } },
    transfers: { create: async () => ({ id: "unused" }) },
  };
  const summary = await runMarketplaceSweep({
    db,
    stripe,
    notifyAdmin: async () => {},
    sendEmail: async (messages) => sent.push(...messages),
    now: new Date("2026-12-05T00:00:00Z"),
    log: () => {},
  });
  assert.equal(summary.autoRefunded, 1);
  assert.equal(refunds[0].amount, 1000);
  assert.ok(db.calls.some(([name, args]) => name === "mkt_restrict_seller_on_ship_failure" && args.p_seller === "seller"));
  assert.equal(sent.length, 3);
});

test("the late marker and seller notice are idempotent", async () => {
  const order = {
    id: "late_once",
    status: "paid",
    seller_id: "seller",
    buyer_id: "buyer",
    series_title: "Saga",
    issue_number: "1",
    ship_by_at: "2026-12-03T23:00:00.000Z",
    total_cents: 1000,
    refunded_cents: 0,
  };
  const db = dbFor({ paid: [order] });
  const sent = [];
  const options = {
    db,
    stripe: { transfers: { create: async () => ({ id: "unused" }) } },
    notifyAdmin: async () => {},
    sendEmail: async (messages) => sent.push(...messages),
    now: new Date("2026-12-04T00:00:00Z"),
    log: () => {},
  };
  const first = await runMarketplaceSweep(options);
  const second = await runMarketplaceSweep(options);
  assert.equal(first.lateMarked, 1);
  assert.equal(second.lateMarked, 0);
  assert.equal(sent.length, 1);
});

test("Stripe session status selects paid, expire-and-cancel, or cancel paths", async () => {
  const orders = [
    { id: "complete", status: "awaiting_payment", stripe_checkout_session_id: "cs_complete", total_cents: 5, currency: "usd", livemode: false },
    { id: "open", status: "awaiting_payment", stripe_checkout_session_id: "cs_open" },
    { id: "expired", status: "awaiting_payment", stripe_checkout_session_id: "cs_expired" },
  ];
  const db = dbFor({ expired: orders });
  const expiredSessions = [];
  const stripe = {
    checkout: {
      sessions: {
        retrieve: async (id) => id === "cs_complete" ? {
          id,
          status: "complete",
          metadata: { order_id: "complete" },
          amount_total: 5,
          currency: "usd",
          payment_status: "paid",
          livemode: false,
          payment_intent: "pi",
        } : { id, status: id === "cs_open" ? "open" : "expired" },
        expire: async (id) => expiredSessions.push(id),
      },
    },
    paymentIntents: { retrieve: async () => ({ id: "pi", latest_charge: "ch" }) },
    refunds: { create: async () => {} },
    transfers: { create: async () => ({ id: "tr" }) },
  };
  const summary = await runMarketplaceSweep({ db, stripe, notifyAdmin: async () => {}, log: () => {} });
  assert.equal(summary.errors, 0);
  assert.deepEqual(expiredSessions, ["cs_open"]);
  assert.ok(db.calls.some((call) => call[0] === "order_transition" && call[1].p_order === "complete" && call[1].p_to === "paid"));
  assert.ok(db.calls.some((call) => call[0] === "order_transition" && call[1].p_order === "open" && call[1].p_to === "cancelled"));
  assert.ok(db.calls.some((call) => call[0] === "order_transition" && call[1].p_order === "expired" && call[1].p_to === "cancelled"));
});

test("database sweep failures contribute to total errors", async () => {
  const summary = await runMarketplaceSweep({
    db: dbFor({ dbSweep: { errors: 2 } }),
    stripe: {},
    notifyAdmin: async () => {},
    log: () => {},
  });
  assert.equal(summary.errors, 2);
});

test("payout schedule params map newer and established sellers", () => {
  assert.deepEqual(payoutScheduleParams("14"), {
    settings: { payouts: { debit_negative_balances: true, schedule: { interval: "daily", delay_days: 14 } } },
  });
  assert.deepEqual(payoutScheduleParams("minimum"), {
    settings: { payouts: { debit_negative_balances: true, schedule: { interval: "daily", delay_days: "minimum" } } },
  });
});

test("payout schedule sweep applies, dry-runs, and continues after one seller fails", async () => {
  const schedules = [
    { user_id: "new", stripe_account_id: "acct_new", want: "14" },
    { user_id: "established", stripe_account_id: "acct_established", want: "minimum" },
  ];
  const updates = [];
  const stripe = {
    accounts: {
      update: async (id, params) => {
        updates.push([id, params]);
        if (id === "acct_new") throw new Error("failed");
      },
    },
    transfers: { create: async () => ({ id: "unused" }) },
  };
  const db = dbFor({ schedules });
  const applied = await runMarketplaceSweep({ db, stripe, notifyAdmin: async () => {}, log: () => {} });
  assert.equal(applied.payoutSchedulesSet, 1);
  assert.equal(applied.errors, 1);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[1], ["acct_established", payoutScheduleParams("minimum")]);
  const dryUpdates = [];
  const dryStripe = { accounts: { update: async (...args) => dryUpdates.push(args) }, transfers: { create: async () => ({ id: "unused" }) } };
  const dry = await runMarketplaceSweep({ db: dbFor({ schedules }), stripe: dryStripe, apply: false, notifyAdmin: async () => {}, log: () => {} });
  assert.equal(dry.payoutSchedulesSet, 2);
  assert.deepEqual(dryUpdates, []);
});
