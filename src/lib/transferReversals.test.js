import assert from "node:assert/strict";
import test from "node:test";
import { reverseTransferForCause, TransferReversalError } from "./transferReversals.js";

function fakeDb({ amount = 100, failFirst = false } = {}) {
  const calls = [];
  let attempts = 0;
  return {
    calls,
    rpc: async (name, args) => {
      calls.push([name, args]);
      if (name === "mkt_prepare_transfer_reversal") {
        return { data: { id: "rev_1", status: "pending", amount_cents: amount, transfer_id: "tr_1" }, error: null };
      }
      if (name === "mkt_complete_transfer_reversal") return { data: { id: "rev_1", status: "succeeded" }, error: null };
      if (name === "mkt_fail_transfer_reversal") {
        attempts++;
        return { data: { id: "rev_1", status: "failed" }, error: null };
      }
      return { data: null, error: null };
    },
    attempts: () => attempts,
    failFirst,
  };
}

test("partial refund reverses only the remaining seller difference", async () => {
  const db = fakeDb({ amount: 75 });
  const reversals = [];
  const stripe = { transfers: { createReversal: async (...args) => { reversals.push(args); return { id: "trr_1" }; } } };
  await reverseTransferForCause({ db, stripe, order: { id: "order-1" }, causeKind: "refund", causeId: "re_1" });
  assert.equal(reversals[0][1].amount, 75);
  assert.equal(reversals[0][2].idempotencyKey, "transfer-reversal-order-1-refund-re_1-75");
  assert.equal(db.calls.filter(([name]) => name === "mkt_complete_transfer_reversal").length, 1);
});

test("a failed reversal is recorded and a later attempt can succeed once", async () => {
  const db = fakeDb({ amount: 200 });
  let calls = 0;
  const stripe = { transfers: { createReversal: async () => {
    calls++;
    if (calls === 1) throw new Error("connected balance is too low");
    return { id: "trr_2" };
  } } };
  const notices = [];
  await assert.rejects(
    () => reverseTransferForCause({ db, stripe, order: { id: "order-2" }, causeKind: "dispute", causeId: "dp_2", notifyAdmin: (message) => notices.push(message) }),
    TransferReversalError,
  );
  assert.equal(db.attempts(), 1);
  await reverseTransferForCause({ db, stripe, order: { id: "order-2" }, causeKind: "dispute", causeId: "dp_2", notifyAdmin: (message) => notices.push(message) });
  assert.equal(calls, 2);
  assert.equal(db.calls.filter(([name]) => name === "mkt_complete_transfer_reversal").length, 1);
  assert.equal(notices.length, 1);
});
