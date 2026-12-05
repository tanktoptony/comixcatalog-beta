import { handlePaidSession } from "../../src/lib/marketplaceWebhook.js";
import { afterOrderTransition } from "../../src/lib/orderEvents.js";
import { sendOrderEmails } from "../../src/lib/orderEmails.js";
import { refundOrder } from "../../src/lib/orderRefunds.js";

function dataOrThrow(result) {
  if (result?.error) throw result.error;
  return result?.data;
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
      }, { idempotencyKey: `transfer-${order.id}-${payoutCents}` });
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
    + `payouts skipped ${summary.skippedRefunded}; feedback checked ${summary.feedbackChecked}; `
    + `feedback reminders ${summary.feedbackReminders}; errors ${summary.errors}.`,
  );
  return summary;
}
