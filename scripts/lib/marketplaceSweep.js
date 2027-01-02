import { handlePaidSession } from "../../src/lib/marketplaceWebhook.js";
import { afterOrderTransition } from "../../src/lib/orderEvents.js";
import { sendOrderEmails } from "../../src/lib/orderEmails.js";
import { refundOrder } from "../../src/lib/orderRefunds.js";
import { reverseTransferForCause } from "../../src/lib/transferReversals.js";

function dataOrThrow(result) {
  if (result?.error) throw result.error;
  return result?.data;
}

export function payoutScheduleParams(want) {
  return {
    settings: {
      payouts: {
        debit_negative_balances: true,
        schedule: { interval: "daily", delay_days: want === "14" ? 14 : "minimum" },
      },
    },
  };
}

async function sweepPayoutSchedules({ db, stripe, apply, log, summary }) {
  const result = await db.rpc("mkt_sellers_needing_payout_schedule", { p_limit: 50 });
  const sellers = dataOrThrow(result) || [];
  for (const seller of sellers) {
    try {
      if (!apply) {
        summary.payoutSchedulesSet++;
        continue;
      }
      await stripe.accounts.update(seller.stripe_account_id, payoutScheduleParams(seller.want));
      dataOrThrow(await db.rpc("mkt_mark_payout_schedule", { p_user: seller.user_id, p_value: seller.want }));
      summary.payoutSchedulesSet++;
    } catch (error) {
      summary.errors++;
      log(`Seller ${seller.user_id} payout schedule failed: ${error.message}`);
    }
  }
}

async function sweepTransitionCandidates(db) {
  const query = db.from("orders").select("*").in("status", ["shipped", "delivered"]);
  if (typeof query.limit !== "function") return [];
  const { data, error } = await query.limit(500);
  if (error) throw error;
  return data || [];
}

async function publishSweepTransitions(db, before) {
  if (!before.length) return;
  const previous = new Map(before.map((order) => [order.id, order.status]));
  const { data, error } = await db.from("orders").select("*").in("id", [...previous.keys()]);
  if (error) throw error;
  for (const order of data || []) {
    if (order.status === previous.get(order.id)) continue;
    if (order.status === "delivered" || order.status === "completed") {
      await afterOrderTransition(db, order, order.status);
    }
  }
}

async function hasOpenNotReceivedDispute(db, order) {
  if (order.status !== "disputed") return false;
  const { data, error } = await db
    .from("order_disputes")
    .select("kind")
    .eq("order_id", order.id)
    .eq("status", "open")
    .maybeSingle();
  if (error) throw error;
  return data?.kind === "not_received";
}

async function sweepPaidShippingDeadlines({ db, stripe, notifyAdmin, apply, log, now, summary, sendEmail }) {
  let afterId = "00000000-0000-0000-0000-000000000000";
  do {
    const result = await db
      .from("orders")
      .select("*")
      .in("status", ["paid", "disputed"])
      .lte("ship_by_at", now.toISOString())
      .gt("id", afterId)
      .order("id")
      .limit(200);
    const orders = dataOrThrow(result) || [];
    for (const order of orders) {
      try {
        const refundEligible = order.status === "paid" || await hasOpenNotReceivedDispute(db, order);
        const refundDue = refundEligible && !order.tracking_number
          && order.ship_by_at
          && now.getTime() >= new Date(order.ship_by_at).getTime() + 86400000;
        if (!apply) {
          summary.lateMarked++;
          if (refundDue) summary.autoRefunded++;
          continue;
        }

        const late = order.status === "paid"
          ? dataOrThrow(await db.rpc("mkt_mark_order_late", { p_order: order.id }))
          : null;
        if (late?.id) {
          summary.lateMarked++;
          await afterOrderTransition(db, late, "shipping_late", { recipientRoles: ["seller"], send: sendEmail });
        }
        if (!refundDue) continue;

        const refunded = await refundOrder({
          db,
          stripe,
          order,
          amountCents: order.total_cents - (order.refunded_cents || 0),
          reason: "Automatic refund: no tracking one day after the ship-by date",
          actorId: null,
          actorRole: "system",
          notifyAdmin,
        });
        await dataOrThrow(await db.rpc("mkt_restrict_seller_on_ship_failure", { p_seller: order.seller_id }));
        await afterOrderTransition(db, refunded || { ...order, status: "refunded", refunded_cents: order.total_cents }, "refunded", { send: sendEmail });
        summary.autoRefunded++;
      } catch (error) {
        summary.errors++;
        log(`Paid order deadline failed for ${order.id}: ${error.message}`);
      }
    }
    if (orders.length < 200) break;
    afterId = orders[orders.length - 1].id;
  } while (true);
}

async function loadOrder(db, id) {
  const query = db.from("orders").select("*").eq("id", id);
  if (typeof query.maybeSingle !== "function") return null;
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}

async function sweepTransferReversals({ db, stripe, notifyAdmin, apply, log, now, summary }) {
  const base = db.from("order_transfer_reversals").select("*");
  if (typeof base.in !== "function") return;
  const query = base.in("status", ["failed", "pending"]).limit(500);
  if (typeof query?.then !== "function") return;
  const { data, error } = await query;
  if (error) throw error;
  for (const reversal of data || []) {
    const due = reversal.status === "failed"
      ? reversal.next_retry_at && new Date(reversal.next_retry_at) <= now
      : reversal.updated_at && new Date(reversal.updated_at).getTime() <= now.getTime() - 10 * 60 * 1000;
    if (!due) continue;
    try {
      const order = await loadOrder(db, reversal.order_id);
      if (!order) continue;
      if (!apply) continue;
      await reverseTransferForCause({
        db,
        stripe,
        order,
        causeKind: reversal.cause_kind,
        causeId: reversal.cause_id,
        notifyAdmin,
      });
      summary.reversalsRetried++;
    } catch (error) {
      summary.errors++;
      log(`Transfer reversal retry failed for ${reversal.order_id}: ${error.message}`);
    }
  }
}

async function sweepReturns({ db, stripe, notifyAdmin, sendEmail, apply, log, now, summary }) {
  const base = db.from("order_returns").select("*");
  if (typeof base.in !== "function") return;
  const query = base.in("status", ["return_shipped", "return_authorized", "returned"]).limit(500);
  if (typeof query?.then !== "function") return;
  const { data: returns, error } = await query;
  if (error) throw error;
  for (const returnRecord of returns || []) {
    try {
      if (returnRecord.status === "return_authorized" && returnRecord.return_deadline_at && new Date(returnRecord.return_deadline_at) <= now) {
        if (!apply) continue;
        const closed = dataOrThrow(await db.rpc("mkt_close_expired_return", { p_return: returnRecord.id }));
        const order = await loadOrder(db, returnRecord.order_id);
        if (closed?.id && order) {
          await sendOrderEmails(db, { ...order, return_record: closed }, "return_overdue", { send: sendEmail });
          await notifyAdmin(`Return deadline passed for order ${order.id}: /admin/orders/${order.id}`);
          summary.returnsOverdue++;
        }
        continue;
      }
      if (returnRecord.status === "return_shipped" && returnRecord.shipped_at && new Date(returnRecord.shipped_at).getTime() <= now.getTime() - 10 * 86400000) {
        if (!apply) continue;
        const escalated = dataOrThrow(await db.rpc("order_mark_return_overdue", { p_return: returnRecord.id }));
        const order = await loadOrder(db, returnRecord.order_id);
        if (escalated?.id && order) {
          await sendOrderEmails(db, { ...order, return_record: escalated }, "return_overdue", { send: sendEmail });
          await notifyAdmin(`Return receipt is overdue for order ${order.id}: /admin/orders/${order.id}`);
          summary.returnsOverdue++;
        }
        continue;
      }
      if (returnRecord.status !== "returned") continue;
      if (!apply) continue;
      const order = await loadOrder(db, returnRecord.order_id);
      if (!order) continue;
      const amountCents = order.total_cents - order.refunded_cents;
      if (amountCents <= 0) continue;
      await refundOrder({
        db,
        stripe,
        order,
        amountCents,
        reason: "Not-as-described return received",
        actorId: null,
        actorRole: "system",
        notifyAdmin,
      });
      const refundRow = dataOrThrow(await db.from("order_refunds").select("stripe_refund_id").eq("order_id", order.id).not("stripe_refund_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle());
      await dataOrThrow(await db.rpc("order_resolve_dispute", {
        p_admin: null,
        p_order: order.id,
        p_outcome: "buyer",
        p_note: "Return received and refund issued",
        p_refund_cents: amountCents,
        p_stripe_refund_id: refundRow?.stripe_refund_id,
      }));
      await sendOrderEmails(db, { ...order, return_record: { ...returnRecord, status: "refunded" }, }, "return_refunded", { recipientRoles: ["buyer"], send: sendEmail });
      summary.returnsRefunded++;
    } catch (error) {
      summary.errors++;
      log(`Return sweep failed for ${returnRecord.order_id}: ${error.message}`);
    }
  }
}

export async function runMarketplaceSweep({
  db,
  stripe,
  notifyAdmin,
  apply = true,
  log = console.log,
  now = new Date(),
  sendEmail,
}) {
  const summary = {
    expired: 0,
    db: {},
    transferred: 0,
    feedbackChecked: 0,
    feedbackReminders: 0,
    skippedRefunded: 0,
    lateMarked: 0,
    autoRefunded: 0,
    reversalsRetried: 0,
    returnsOverdue: 0,
    returnsRefunded: 0,
    payoutSchedulesSet: 0,
    errors: 0,
  };
  // Keyset by id: cancelled rows drop out of the filter, so offset paging would skip rows.
  let afterId = "00000000-0000-0000-0000-000000000000";

  do {
    const result = await db
      .from("orders")
      .select("*")
      .in("status", ["created", "awaiting_payment"])
      .lt("checkout_expires_at", now.toISOString())
      .gt("id", afterId)
      .order("id")
      .limit(200);
    const orders = dataOrThrow(result) || [];

    for (const order of orders) {
      try {
        if (!apply) {
          summary.expired++;
          continue;
        }
        if (order.status === "awaiting_payment" && order.stripe_checkout_session_id) {
          const session = await stripe.checkout.sessions.retrieve(order.stripe_checkout_session_id);
          if (session.status === "complete") {
            await handlePaidSession(session, null, { db, stripe, notifyAdmin });
            continue;
          }
          if (session.status === "open") {
            await stripe.checkout.sessions.expire(order.stripe_checkout_session_id);
          }
        }
        const cancelledResult = await dataOrThrow(await db.rpc("order_transition", {
          p_order: order.id,
          p_to: "cancelled",
          p_actor_id: null,
          p_actor_role: "system",
          p_payload: {},
          p_request_id: null,
          p_stripe_event_id: null,
        }));
        await afterOrderTransition(db, cancelledResult || { ...order, status: "cancelled" }, "cancelled");
        summary.expired++;
      } catch (error) {
        summary.errors++;
        log(`Order ${order.id} expiry failed: ${error.message}`);
      }
    }
    if (orders.length < 200) break;
    afterId = orders[orders.length - 1].id;
  } while (true);

  if (apply) {
    try {
      const beforeSweep = await sweepTransitionCandidates(db);
      summary.db = await dataOrThrow(await db.rpc("order_sweep_db", {})) || {};
      summary.errors += summary.db.errors || 0;
      await publishSweepTransitions(db, beforeSweep);
    } catch (error) {
      summary.errors++;
      log(`Database sweep failed: ${error.message}`);
    }
  }

  try {
    await sweepPaidShippingDeadlines({ db, stripe, notifyAdmin, apply, log, now, summary, sendEmail });
  } catch (error) {
    summary.errors++;
    log(`Paid shipping deadline sweep failed: ${error.message}`);
  }

  try {
    await sweepTransferReversals({ db, stripe, notifyAdmin, apply, log, now, summary });
    await sweepReturns({ db, stripe, notifyAdmin, sendEmail, apply, log, now, summary });
  } catch (error) {
    summary.errors++;
    log(`Reversal and return sweep failed: ${error.message}`);
  }

  if (apply) {
    try {
      summary.feedbackChecked = await dataOrThrow(await db.rpc("mkt_feedback_sweep", {})) || 0;
    } catch (error) {
      summary.errors++;
      log(`Feedback standing sweep failed: ${error.message}`);
    }

    try {
      const reminderBefore = new Date(now.getTime() - 7 * 86400000).toISOString();
      const reminderAfter = new Date(now.getTime() - 8 * 86400000).toISOString();
      const { data: reminderOrders, error } = await db
        .from("orders")
        .select("*")
        .eq("status", "completed")
        .gte("completed_at", reminderAfter)
        .lte("completed_at", reminderBefore)
        .limit(500);
      if (error) throw error;
      for (const order of reminderOrders || []) {
        const feedback = await dataOrThrow(await db.from("order_feedback").select("author_id").eq("order_id", order.id)) || [];
        const rated = new Set(feedback.map((row) => row.author_id));
        for (const role of ["buyer", "seller"]) {
          if (rated.has(order[`${role}_id`])) continue;
          await sendOrderEmails(db, order, "feedback_reminder", { recipientRoles: [role] });
          summary.feedbackReminders++;
        }
      }
    } catch (error) {
      summary.errors++;
      log(`Feedback reminder sweep failed: ${error.message}`);
    }
  }

  try {
    await sweepPayoutSchedules({ db, stripe, apply, log, summary });
  } catch (error) {
    summary.errors++;
    log(`Payout schedule query failed: ${error.message}`);
  }

  let due = [];
  try {
    due = await dataOrThrow(await db.rpc("mkt_payout_due", { p_limit: 50 })) || [];
  } catch (error) {
    summary.errors++;
    log(`Payout query failed: ${error.message}`);
  }

  for (const order of due) {
    try {
      const payoutResult = await db.rpc("mkt_order_payout_due", { p_order: order.id });
      if (payoutResult?.error) throw payoutResult.error;
      const payoutCents = Number(payoutResult?.data);
      if (!Number.isInteger(payoutCents) || payoutCents <= 0) {
        summary.skippedRefunded++;
        continue;
      }
      if (!apply) {
        summary.transferred++;
        continue;
      }
      const { data: seller, error } = await db
        .from("seller_accounts")
        .select("stripe_account_id")
        .eq("user_id", order.seller_id)
        .single();
      if (error) throw error;
      const transfer = await stripe.transfers.create({
        amount: payoutCents,
        currency: "usd",
        destination: seller.stripe_account_id,
        source_transaction: order.stripe_charge_id,
        transfer_group: order.id,
        metadata: { order_id: order.id },
      }, { idempotencyKey: `transfer-${order.id}-${payoutCents}-${order.stripe_transfer_id || "first"}` });
      await dataOrThrow(await db.rpc("order_mark_transferred", {
        p_order: order.id,
        p_transfer_id: transfer.id,
        p_stripe_event_id: null,
      }));
      summary.transferred++;
    } catch (error) {
      summary.errors++;
      log(`Order ${order.id} transfer failed: ${error.message}`);
    }
  }

  const mode = apply ? "applied" : "dry run";
  log(
    `Marketplace sweep: ${mode}; expired ${summary.expired}; transferred ${summary.transferred}; `
    + `late ${summary.lateMarked}; auto-refunded ${summary.autoRefunded}; `
    + `reversal retries ${summary.reversalsRetried}; returns overdue ${summary.returnsOverdue}; `
    + `payout schedules set ${summary.payoutSchedulesSet}; `
    + `payouts skipped ${summary.skippedRefunded}; feedback checked ${summary.feedbackChecked}; `
    + `feedback reminders ${summary.feedbackReminders}; errors ${summary.errors}.`,
  );
  return summary;
}
