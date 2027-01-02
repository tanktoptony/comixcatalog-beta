import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  asOwner,
  asService,
  asUser,
  createOrder,
  newClient,
  seedListing,
  seedUser,
  startDatabase,
  stopDatabase,
  transition,
} from "./harness.js";

before(async () => startDatabase());
after(async () => stopDatabase());

async function client() {
  const db = newClient();
  await db.connect();
  return db;
}

async function paidOrder(db, issue = Math.floor(Math.random() * 1000000), priceCents = 1000) {
  const sellerId = randomUUID();
  const buyerId = randomUUID();
  await seedUser(db, sellerId);
  await seedUser(db, buyerId);
  const { listingId, collectionId } = await seedListing(db, { sellerId, priceCents, issue });
  if (priceCents >= 10000) {
    await asOwner(db);
    await db.query("insert into public.listing_photos(listing_id,collection_id,owner_id,storage_path,thumb_path,kind) values($1,$2,$3,'front','front','front'),($1,$2,$3,'back','back','back')", [listingId, collectionId, sellerId]);
  }
  const created = await createOrder(db, buyerId, listingId, randomUUID());
  const awaiting = await transition(db, created.id, "awaiting_payment", null, "system", {
    stripe_checkout_session_id: `cs_${created.id}`,
  });
  const paid = await transition(db, created.id, "paid", null, "stripe", {
    stripe_checkout_session_id: awaiting.stripe_checkout_session_id,
    amount_total: awaiting.total_cents,
    currency: "usd",
    livemode: false,
    stripe_payment_intent_id: `pi_${created.id}`,
    stripe_charge_id: `ch_${created.id}`,
    ship_to: {},
  });
  return { order: paid, sellerId, buyerId };
}

async function shippedOrder(db, priceCents = 1000) {
  const setup = await paidOrder(db, Math.floor(Math.random() * 1000000), priceCents);
  setup.order = await transition(db, setup.order.id, "shipped", setup.sellerId, "seller", {
    tracking_carrier: "usps",
    tracking_number: `track-${setup.order.id.slice(0, 8)}`,
  });
  return setup;
}

async function openDispute(db, setup, kind = "not_received") {
  await asService(db);
  return (await db.query(
    "select * from public.order_open_dispute($1,$2,$3,$4)",
    [setup.order.id, setup.buyerId, kind, "The package has not arrived yet."],
  )).rows[0];
}

async function completedTransferredOrder(db, priceCents = 1000) {
  const setup = await shippedOrder(db, priceCents);
  await transition(db, setup.order.id, "delivered", setup.buyerId, "buyer");
  await asOwner(db);
  await db.query("update public.orders set delivered_at=now()-interval '4 days' where id=$1", [setup.order.id]);
  await transition(db, setup.order.id, "completed", null, "system");
  await asOwner(db);
  const order = (await db.query(
    "update public.orders set completed_at=now()-interval '2 days', stripe_transfer_id=$2, transferred_cents=seller_net_cents, transferred_at=now() where id=$1 returning *",
    [setup.order.id, `tr_${setup.order.id}`],
  )).rows[0];
  await db.query("update public.seller_accounts set tier='established', bank_changed_at=null where user_id=$1", [setup.sellerId]);
  return { ...setup, order };
}

async function completedUntransferredOrder(db, sellerId) {
  const setup = await sellerOrder(db, sellerId);
  await transition(db, setup.order.id, "delivered", setup.buyerId, "buyer");
  await asOwner(db);
  await db.query("update public.orders set delivered_at=now()-interval '4 days' where id=$1", [setup.order.id]);
  await transition(db, setup.order.id, "completed", null, "system");
  await asOwner(db);
  await db.query("update public.orders set completed_at=now()-interval '2 days', paid_at=now()-interval '20 days' where id=$1", [setup.order.id]);
  await db.query("update public.seller_accounts set tier='established', bank_changed_at=null where user_id=$1", [sellerId]);
  return setup;
}

test("an open chargeback takes the prorated seller share from a transferred order", async () => {
  const db = await client();
  const setup = await completedTransferredOrder(db);
  const sellerNet = setup.order.seller_net_cents;
  await asService(db);
  await db.query("select public.order_record_chargeback($1,$2,$3,$4)", [setup.order.id, "dp_half_share", "evt_open_half", 500]);
  assert.equal((await db.query("select public.mkt_transfer_reversal_due($1) due", [setup.order.id])).rows[0].due, Math.round(500 * sellerNet / setup.order.total_cents));
  const full = await completedTransferredOrder(db);
  await asService(db);
  await db.query("select public.order_record_chargeback($1,$2,$3,$4)", [full.order.id, "dp_full_share", "evt_open_full", full.order.total_cents]);
  assert.equal((await db.query("select public.mkt_transfer_reversal_due($1) due", [full.order.id])).rows[0].due, full.order.seller_net_cents);
  await db.end();
});

test("a lost chargeback close preserves the open-time reversal amount", async () => {
  const db = await client();
  const setup = await completedTransferredOrder(db);
  await asService(db);
  await db.query("select public.order_record_chargeback($1,$2,$3,$4)", [setup.order.id, "dp_lost_open", "evt_lost_open", 400]);
  const openOwed = (await db.query("select public.mkt_order_seller_owed($1) owed", [setup.order.id])).rows[0].owed;
  const reversal = (await db.query("select * from public.mkt_prepare_transfer_reversal($1,'dispute','dp_lost_open')", [setup.order.id])).rows[0];
  await db.query("select public.mkt_complete_transfer_reversal($1,'trr_lost_open')", [reversal.id]);
  await db.query("select public.order_close_chargeback($1,false,$2)", ["dp_lost_open", "evt_lost_close"]);
  assert.equal((await db.query("select public.mkt_order_seller_owed($1) owed", [setup.order.id])).rows[0].owed, openOwed);
  assert.equal((await db.query("select public.mkt_transfer_reversal_due($1) due", [setup.order.id])).rows[0].due, 0);
  await db.end();
});

test("a won chargeback makes the reversed amount payable again and supports retransfers", async () => {
  const db = await client();
  const setup = await completedTransferredOrder(db);
  const originalTransferred = setup.order.transferred_cents;
  await asService(db);
  await db.query("select public.order_record_chargeback($1,$2,$3,$4)", [setup.order.id, "dp_won_open", "evt_won_open", 300]);
  const reversal = (await db.query("select * from public.mkt_prepare_transfer_reversal($1,'dispute','dp_won_open')", [setup.order.id])).rows[0];
  await db.query("select public.mkt_complete_transfer_reversal($1,'trr_won_open')", [reversal.id]);
  const reversed = reversal.amount_cents;
  await db.query("select public.order_close_chargeback($1,true,$2)", ["dp_won_open", "evt_won_close"]);
  assert.equal((await db.query("select status from public.orders where id=$1", [setup.order.id])).rows[0].status, "completed");
  assert.equal((await db.query("select public.mkt_order_payout_due($1) due", [setup.order.id])).rows[0].due, reversed);
  assert.ok((await db.query("select id from public.mkt_payout_due() where id=$1", [setup.order.id])).rowCount === 1);
  await db.query("select public.order_mark_transferred($1,'tr_repaid')", [setup.order.id]);
  const paidAgain = (await db.query("select transferred_cents,stripe_transfer_id from public.orders where id=$1", [setup.order.id])).rows[0];
  assert.equal(paidAgain.transferred_cents, originalTransferred);
  assert.equal(paidAgain.stripe_transfer_id, "tr_repaid");
  assert.equal((await db.query("select count(*)::int n from public.marketplace_audit_log where entity_id=$1 and action='retransferred'", [setup.order.id])).rows[0].n, 1);
  await db.query("select public.order_mark_transferred($1,'tr_repaid')", [setup.order.id]);
  await assert.rejects(db.query("select public.order_mark_transferred($1,'tr_third')", [setup.order.id]), (error) => error.code === "55000");
  await db.end();
});

test("an open chargeback pauses all payouts for that seller", async () => {
  const db = await client();
  const sellerId = randomUUID();
  await seedUser(db, sellerId);
  const first = await completedUntransferredOrder(db, sellerId);
  const second = await completedUntransferredOrder(db, sellerId);
  await asService(db);
  await db.query("select public.order_record_chargeback($1,$2,$3)", [second.order.id, "dp_seller_pause", "evt_seller_pause"]);
  assert.equal((await db.query("select id from public.mkt_payout_due() where id=$1", [first.order.id])).rowCount, 0);
  await db.query("select public.order_close_chargeback($1,true,$2)", ["dp_seller_pause", "evt_seller_resume"]);
  assert.equal((await db.query("select id from public.mkt_payout_due() where id=$1", [first.order.id])).rowCount, 1);
  await db.end();
});

test("an open chargeback on a never-transferred order records a succeeded zero reversal", async () => {
  const db = await client();
  const sellerId = randomUUID();
  await seedUser(db, sellerId);
  const setup = await completedUntransferredOrder(db, sellerId);
  await asService(db);
  await db.query("select public.order_record_chargeback($1,$2,$3)", [setup.order.id, "dp_zero_reversal", "evt_zero_reversal"]);
  assert.equal((await db.query("select public.mkt_transfer_reversal_due($1) due", [setup.order.id])).rows[0].due, 0);
  const reversal = (await db.query("select * from public.mkt_prepare_transfer_reversal($1,'dispute','dp_zero_reversal')", [setup.order.id])).rows[0];
  assert.equal(reversal.amount_cents, 0);
  assert.equal(reversal.status, "succeeded");
  await db.end();
});

test("failure modes reject early, late, non-buyer, and second disputes", async () => {
  const db = await client();
  const paid = await paidOrder(db);
  await assert.rejects(() => openDispute(db, paid), { code: "55000" });
  await asOwner(db);
  await db.query("update public.orders set ship_by_at = now() - interval '1 minute' where id = $1", [paid.order.id]);
  await asService(db);
  await openDispute(db, paid);
  await db.query("select public.order_record_refund($1,$2,'Automatic no-ship refund',null,'system','re_no_ship',null)", [paid.order.id, paid.order.total_cents]);
  assert.equal((await db.query("select status from public.orders where id = $1", [paid.order.id])).rows[0].status, "refunded");
  const shipped = await shippedOrder(db);
  await asService(db);
  await assert.rejects(
    () => db.query("select public.order_open_dispute($1,$2,$3,$4)", [shipped.order.id, paid.buyerId, "not_received", "This package never arrived."]),
    { code: "42501" },
  );
  await openDispute(db, shipped);
  await assert.rejects(() => openDispute(db, shipped, "not_as_described"), { code: "55000" });
  const completed = await shippedOrder(db);
  const delivered = await transition(db, completed.order.id, "delivered", completed.buyerId, "buyer", {});
  await asOwner(db);
  await db.query("update public.orders set delivered_at=now()-interval '4 days' where id=$1", [delivered.id]);
  completed.order = await transition(db, delivered.id, "completed", null, "system", {});
  await assert.rejects(() => openDispute(db, completed), { code: "55000" });
  await db.end();
});

test("an unshipped order refunded after a not-received claim gives the seller's copy back and closes the claim", async () => {
  const db = await client();
  try {
    const setup = await paidOrder(db);
    await asOwner(db);
    await db.query("update public.orders set ship_by_at = now() - interval '2 days' where id = $1", [setup.order.id]);
    const dispute = await openDispute(db, setup, "not_received");
    await asService(db);
    const refunded = (await db.query(
      "select * from public.order_record_refund($1,$2,$3,null,'system',$4,null)",
      [setup.order.id, setup.order.total_cents, "Automatic refund: no tracking one day after the ship-by date", `re_${setup.order.id}`],
    )).rows[0];
    assert.equal(refunded.status, "refunded");
    await asOwner(db);
    const sale = (await db.query("select status from public.sold_items where id = $1", [setup.order.sold_item_id])).rows[0];
    assert.equal(sale.status, "refunded");
    const restored = (await db.query("select count(*)::int as n from public.user_collections where user_id = $1 and status = 'owned'", [setup.sellerId])).rows[0];
    assert.equal(restored.n, 1, "the copy is back in the seller's library");
    const closed = (await db.query("select status from public.order_disputes where id = $1", [dispute.id])).rows[0];
    assert.equal(closed.status, "resolved_buyer");
    const audit = (await db.query("select count(*)::int as n from public.marketplace_audit_log where entity = 'dispute' and entity_id = $1 and action = 'dispute_closed_by_refund'", [dispute.id])).rows[0];
    assert.equal(audit.n, 1);
  } finally {
    await db.end();
  }
});

test("a shipped order refunded in full keeps the copy off the seller's shelf", async () => {
  const db = await client();
  try {
    const setup = await shippedOrder(db);
    await asService(db);
    await db.query("select public.order_record_refund($1,$2,'Dashboard refund',null,'stripe',$3,null)", [setup.order.id, setup.order.total_cents, `re_${setup.order.id}`]);
    await asOwner(db);
    const restored = (await db.query("select count(*)::int as n from public.user_collections where user_id = $1 and status = 'owned'", [setup.sellerId])).rows[0];
    assert.equal(restored.n, 0);
  } finally {
    await db.end();
  }
});

test("a partial refund leaves the exact seller remainder and a full refund leaves none", async () => {
  const db = await client();
  const partial = await shippedOrder(db);
  await transition(db, partial.order.id, "delivered", partial.buyerId, "buyer");
  await asOwner(db);
  await db.query("update public.orders set delivered_at = now() - interval '4 days' where id = $1", [partial.order.id]);
  await transition(db, partial.order.id, "completed", null, "system");
  const amounts = (await db.query("select seller_net_cents, total_cents from public.orders where id = $1", [partial.order.id])).rows[0];
  const sellerNet = amounts.seller_net_cents;
  // The seller gives back their proportional share of a refund; the platform refunds its fee share.
  const sellerShare = Math.round(300 * sellerNet / amounts.total_cents);
  await asOwner(db);
  await db.query("update public.seller_accounts set tier = 'established' where user_id = $1", [partial.sellerId]);
  await asService(db);
  await db.query("select public.order_record_refund($1,300,'Partial buyer refund',null,'admin','re_payout_partial',null)", [partial.order.id]);
  assert.equal((await db.query("select public.mkt_order_payout_due($1) due", [partial.order.id])).rows[0].due, sellerNet - sellerShare);
  assert.equal((await db.query("select id from public.mkt_payout_due() where id = $1", [partial.order.id])).rowCount, 1);
  await db.query("select public.order_mark_transferred($1,'tr_partial')", [partial.order.id]);
  assert.equal((await db.query("select public.mkt_order_payout_due($1) due", [partial.order.id])).rows[0].due, 0);
  assert.equal((await db.query("select transferred_cents from public.orders where id = $1", [partial.order.id])).rows[0].transferred_cents, sellerNet - sellerShare);

  const full = await shippedOrder(db);
  await transition(db, full.order.id, "delivered", full.buyerId, "buyer");
  await asOwner(db);
  await db.query("update public.orders set delivered_at = now() - interval '4 days' where id = $1", [full.order.id]);
  await transition(db, full.order.id, "completed", null, "system");
  await asService(db);
  await db.query("select public.order_record_refund($1,$2,'Full buyer refund',null,'admin','re_payout_full',null)", [full.order.id, full.order.total_cents]);
  assert.equal((await db.query("select public.mkt_order_payout_due($1) due", [full.order.id])).rows[0].due, 0);
  assert.equal((await db.query("select id from public.mkt_payout_due() where id = $1", [full.order.id])).rowCount, 0);
  await db.end();
});

test("chargeback supersedes an open buyer dispute and closes idempotently", async () => {
  const db = await client();
  const setup = await shippedOrder(db);
  const buyerDispute = await openDispute(db, setup);
  await asService(db);
  await db.query("select public.order_record_chargeback($1,$2,$3)", [setup.order.id, "dp_supersede", "evt_created"]);
  await asOwner(db);
  const rows = (await db.query("select * from public.order_disputes where order_id=$1 order by opened_at", [setup.order.id])).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.id === buyerDispute.id).status, "withdrawn");
  assert.equal(rows.find((row) => row.id === buyerDispute.id).resolution_note, "Superseded by a card chargeback");
  assert.equal(rows.find((row) => row.kind === "chargeback").status, "open");
  await asService(db);
  await db.query("select public.order_close_chargeback($1,false,$2)", ["dp_supersede", "evt_closed"]);
  await db.query("select public.order_close_chargeback($1,false,$2)", ["dp_supersede", "evt_closed"]);
  const order = (await db.query("select * from public.orders where id=$1", [setup.order.id])).rows[0];
  assert.equal(order.refunded_cents, order.total_cents);
  assert.equal((await db.query("select count(*)::int n from public.marketplace_audit_log where stripe_event_id='evt_closed'", [])).rows[0].n, 2);
  await db.end();
});

test("withdraw restores shipped status and parties alone can read records", async () => {
  const db = await client();
  const setup = await shippedOrder(db);
  await openDispute(db, setup, "not_as_described");
  const adminId = randomUUID();
  const strangerId = randomUUID();
  await seedUser(db, adminId);
  await seedUser(db, strangerId);
  await asService(db);
  await db.query("select public.order_resolve_dispute($1,$2,'withdrawn','Buyer withdrew the claim',null)", [adminId, setup.order.id]);
  assert.equal((await db.query("select status from public.orders where id=$1", [setup.order.id])).rows[0].status, "shipped");
  await db.query("select public.order_record_refund($1,100,'Courtesy refund',$2,'admin','re_rls',null)", [setup.order.id, adminId]);
  await asUser(db, setup.buyerId);
  assert.equal((await db.query("select order_id,status from public.order_disputes where order_id=$1", [setup.order.id])).rowCount, 1);
  assert.equal((await db.query("select order_id,amount_cents,reason,status,created_at from public.order_refunds where order_id=$1", [setup.order.id])).rowCount, 1);
  await asUser(db, strangerId);
  assert.equal((await db.query("select order_id,status from public.order_disputes where order_id=$1", [setup.order.id])).rowCount, 0);
  assert.equal((await db.query("select order_id,amount_cents,reason,status,created_at from public.order_refunds where order_id=$1", [setup.order.id])).rowCount, 0);
  await db.end();
});

test("refund identifiers are idempotent and concurrent refunds cannot exceed total", async () => {
  const setupDb = await client();
  const setup = await paidOrder(setupDb);
  await setupDb.end();
  const refund = async (id, amount) => {
    const db = await client();
    try {
      await asService(db);
      await db.query("select public.order_record_refund($1,$2,'Admin refund',null,'admin',$3,null)", [setup.order.id, amount, id]);
      return "ok";
    } catch (error) {
      return error.code;
    } finally {
      await db.end();
    }
  };
  assert.equal(await refund("re_once", 100), "ok");
  assert.equal(await refund("re_once", 100), "ok");
  const results = await Promise.all([refund("re_a", 900), refund("re_b", 900)]);
  assert.equal(results.filter((value) => value === "ok").length, 1);
  const check = await client();
  await asOwner(check);
  assert.equal((await check.query("select refunded_cents from public.orders where id=$1", [setup.order.id])).rows[0].refunded_cents, 1000);
  assert.equal((await check.query("select count(*)::int n from public.order_refunds where order_id=$1", [setup.order.id])).rows[0].n, 2);
  await check.end();
});

// One seller, many orders: for payout and standing rules that look across a seller's orders.
async function sellerOrder(db, sellerId, tier = "established") {
  const buyerId = randomUUID();
  await seedUser(db, buyerId);
  const { listingId } = await seedListing(db, { sellerId, priceCents: 1000, issue: Math.floor(Math.random() * 1000000), tier });
  const created = await createOrder(db, buyerId, listingId, randomUUID());
  const awaiting = await transition(db, created.id, "awaiting_payment", null, "system", { stripe_checkout_session_id: `cs_${created.id}` });
  await transition(db, created.id, "paid", null, "stripe", {
    stripe_checkout_session_id: awaiting.stripe_checkout_session_id,
    amount_total: awaiting.total_cents,
    currency: "usd",
    livemode: false,
    stripe_payment_intent_id: `pi_${created.id}`,
    stripe_charge_id: `ch_${created.id}`,
    ship_to: {},
  });
  const shipped = await transition(db, created.id, "shipped", sellerId, "seller", { tracking_number: `track${created.id.slice(0, 8)}`, tracking_carrier: "usps" });
  return { order: shipped, sellerId, buyerId };
}

async function dueIds(db) {
  await asService(db);
  return (await db.query("select id from public.mkt_payout_due()")).rows.map((row) => row.id);
}

test("an open dispute row holds the payout even when the order reads completed", async () => {
  const db = await client();
  const sellerId = randomUUID();
  await seedUser(db, sellerId);
  const setup = await sellerOrder(db, sellerId);
  await transition(db, setup.order.id, "delivered", setup.buyerId, "buyer");
  await asOwner(db);
  await db.query("update public.orders set delivered_at = now() - interval '4 days' where id = $1", [setup.order.id]);
  await transition(db, setup.order.id, "completed", null, "system");
  assert.ok((await dueIds(db)).includes(setup.order.id), "completed order is due");
  await asOwner(db);
  await db.query(
    "insert into public.order_disputes (order_id, kind, stripe_dispute_id, reason_text) values ($1, 'chargeback', 'dp_hold', 'Stripe chargeback')",
    [setup.order.id],
  );
  assert.ok(!(await dueIds(db)).includes(setup.order.id), "open dispute holds the payout");
  await asOwner(db);
  await db.query("update public.order_disputes set status = 'resolved_seller', resolved_at = now() where stripe_dispute_id = 'dp_hold'");
  assert.ok((await dueIds(db)).includes(setup.order.id), "resolved dispute releases it");
  await db.end();
});

test("a buyer win needs a Stripe refund id and never double-counts the refund", async () => {
  const db = await client();
  const adminId = randomUUID();
  await seedUser(db, adminId);
  const setup = await shippedOrder(db);
  await openDispute(db, setup);
  await asService(db);
  await assert.rejects(
    () => db.query("select public.order_resolve_dispute($1,$2,'buyer','Refunding part',300,null)", [adminId, setup.order.id]),
    { code: "22023" },
  );
  // What the admin route does: refund in Stripe and record it, then resolve with the same refund id.
  await db.query("select public.order_record_refund($1,300,'Refunding part',$2,'admin','re_partial',null)", [setup.order.id, adminId]);
  await db.query("select public.order_resolve_dispute($1,$2,'buyer','Refunding part',300,'re_partial')", [adminId, setup.order.id]);
  await asOwner(db);
  const order = (await db.query("select status, refunded_cents from public.orders where id = $1", [setup.order.id])).rows[0];
  assert.equal(order.refunded_cents, 300);
  assert.equal(order.status, "completed");
  assert.equal((await db.query("select status from public.order_disputes where order_id = $1", [setup.order.id])).rows[0].status, "resolved_buyer");
  assert.equal((await db.query("select count(*)::int n from public.order_refunds where order_id = $1", [setup.order.id])).rows[0].n, 1);
  await db.end();
});

test("a seller win completes the order and closes the dispute", async () => {
  const db = await client();
  const adminId = randomUUID();
  await seedUser(db, adminId);
  const setup = await shippedOrder(db);
  await openDispute(db, setup);
  await asService(db);
  await db.query("select public.order_resolve_dispute($1,$2,'seller','Tracking shows delivered',null,null)", [adminId, setup.order.id]);
  await asOwner(db);
  assert.equal((await db.query("select status from public.orders where id = $1", [setup.order.id])).rows[0].status, "completed");
  assert.equal((await db.query("select status from public.order_disputes where order_id = $1", [setup.order.id])).rows[0].status, "resolved_seller");
  await db.end();
});

test("two disputes lost in 90 days limit the seller, with an audit row", async () => {
  const db = await client();
  const sellerId = randomUUID();
  await seedUser(db, sellerId);
  for (const [index, id] of ["dp_lost_1", "dp_lost_2"].entries()) {
    const setup = await sellerOrder(db, sellerId);
    await asService(db);
    await db.query("select public.order_record_chargeback($1,$2,$3)", [setup.order.id, id, `evt_open_${index}`]);
    await db.query("select public.order_close_chargeback($1,false,$2)", [id, `evt_lost_${index}`]);
    await asOwner(db);
    const tier = (await db.query("select tier from public.seller_accounts where user_id = $1", [sellerId])).rows[0].tier;
    assert.equal(tier, index === 0 ? "established" : "limited");
  }
  assert.equal(
    (await db.query("select count(*)::int n from public.marketplace_audit_log where entity_id = $1 and action = 'tier_limited_disputes'", [sellerId])).rows[0].n,
    1,
  );
  await db.end();
});

test("a not-as-described return uses the seller's label and refunds the full total", async () => {
  const db = await client();
  const setup = await shippedOrder(db, 20000);
  await openDispute(db, setup, "not_as_described");
  await asService(db);
  await assert.rejects(() => db.query("select public.order_authorize_return($1,$2,$3,'ups','1Z9999999999999999')", [setup.order.id, setup.sellerId, `${randomUUID()}/x.pdf`]), { code: "22023" });
  const authorized = (await db.query("select * from public.order_authorize_return($1,$2,$3,'ups','1Z9999999999999999')", [setup.order.id, setup.sellerId, `${setup.order.id}/x.pdf`])).rows[0];
  await db.query("select public.order_ship_return($1,$2)", [setup.order.id, setup.buyerId]);
  await db.query("select public.order_receive_return($1,$2)", [setup.order.id, setup.sellerId]);
  await asOwner(db);
  const order = (await db.query("update public.orders set status='completed', completed_at=now(), stripe_transfer_id='tr_return', transferred_cents=seller_net_cents, transferred_at=now() where id=$1 returning *", [setup.order.id])).rows[0];
  await asService(db);
  const refundAmount = order.total_cents - order.refunded_cents;
  await db.query("select public.order_record_refund($1,$2,'Return received',null,'admin','re_return',null)", [order.id, refundAmount]);
  const due = (await db.query("select public.mkt_transfer_reversal_due($1) due", [order.id])).rows[0].due;
  assert.equal(due, order.transferred_cents);
  const reversal = (await db.query("select * from public.mkt_prepare_transfer_reversal($1,'refund','re_return')", [order.id])).rows[0];
  assert.equal(reversal.amount_cents, due);
  await db.query("select public.mkt_complete_transfer_reversal($1,'trr_return')", [reversal.id]);
  const after = (await db.query("select transferred_cents,refunded_cents from public.orders where id=$1", [order.id])).rows[0];
  assert.equal(after.transferred_cents, order.transferred_cents - due);
  assert.equal(after.refunded_cents, refundAmount);
  assert.equal(authorized.status, "return_authorized");
  await db.end();
});

test("a partial refund reverses only the seller share of the refund", async () => {
  const db = await client();
  const setup = await shippedOrder(db, 20000);
  await asOwner(db);
  const order = (await db.query("update public.orders set status='completed', completed_at=now(), stripe_transfer_id=$2, transferred_cents=seller_net_cents, transferred_at=now() where id=$1 returning *", [setup.order.id, `tr_partial_${setup.order.id}`])).rows[0];
  await asService(db);
  const half = Math.floor(order.total_cents / 2);
  await db.query("select public.order_record_refund($1,$2,'Partial refund',null,'admin',$3,null)", [order.id, half, `re_partial_return_${setup.order.id}`]);
  const due = (await db.query("select public.mkt_transfer_reversal_due($1) due", [order.id])).rows[0].due;
  assert.equal(due, order.transferred_cents - (order.seller_net_cents - Math.round(half * order.seller_net_cents / order.total_cents)));
  await db.end();
});

test("an expired authorized return closes for the seller and releases payout hold", async () => {
  const db = await client();
  const setup = await shippedOrder(db);
  await openDispute(db, setup, "not_as_described");
  await asService(db);
  await db.query("select public.order_authorize_return($1,$2,$3,'ups','1Z9999999999999999')", [setup.order.id, setup.sellerId, `${setup.order.id}/x.pdf`]);
  await asService(db);
  await db.query("update public.order_returns set return_deadline_at=now()-interval '1 minute' where order_id=$1", [setup.order.id]);
  await asService(db);
  const closed = (await db.query("select * from public.mkt_close_expired_return((select id from public.order_returns where order_id=$1))", [setup.order.id])).rows[0];
  assert.equal(closed.status, "return_exception");
  await asOwner(db);
  assert.equal((await db.query("select status from public.order_disputes where order_id=$1", [setup.order.id])).rows[0].status, "resolved_seller");
  assert.equal((await db.query("select status from public.orders where id=$1", [setup.order.id])).rows[0].status, "completed");
  await db.end();
});

test("an open return blocks payout even when the order is completed", async () => {
  const db = await client();
  const setup = await shippedOrder(db);
  await openDispute(db, setup, "not_as_described");
  await asOwner(db);
  await db.query("update public.orders set status='completed', completed_at=now() where id=$1", [setup.order.id]);
  assert.equal((await db.query("select public.mkt_order_payout_due($1) due", [setup.order.id])).rows[0].due, 0);
  assert.equal((await dueIds(db)).includes(setup.order.id), false);
  await db.end();
});

test("a failed transfer reversal freezes payouts and is retryable without a second record", async () => {
  const db = await client();
  const setup = await shippedOrder(db, 20000);
  await asOwner(db);
  const order = (await db.query("update public.orders set status='completed', completed_at=now(), stripe_transfer_id='tr_failed', transferred_cents=seller_net_cents, transferred_at=now() where id=$1 returning *", [setup.order.id])).rows[0];
  await asService(db);
  await db.query("select public.order_record_refund($1,1000,'Dashboard refund',null,'stripe','re_failed',null)", [order.id]);
  const reversal = (await db.query("select * from public.mkt_prepare_transfer_reversal($1,'refund','re_failed')", [order.id])).rows[0];
  await db.query("select public.mkt_fail_transfer_reversal($1,'connected balance too low')", [reversal.id]);
  await asOwner(db);
  assert.equal((await db.query("select payouts_frozen from public.seller_accounts where user_id=$1", [setup.sellerId])).rows[0].payouts_frozen, true);
  await db.query("update public.order_transfer_reversals set next_retry_at=now()-interval '1 minute' where id=$1", [reversal.id]);
  await asService(db);
  const retry = (await db.query("select * from public.mkt_prepare_transfer_reversal($1,'refund','re_failed')", [order.id])).rows[0];
  assert.equal(retry.id, reversal.id);
  assert.equal(retry.status, "pending");
  assert.equal((await db.query("select count(*)::int n from public.order_transfer_reversals where order_id=$1", [order.id])).rows[0].n, 1);
  await db.end();
});
