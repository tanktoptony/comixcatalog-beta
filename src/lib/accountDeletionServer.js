// The account deletion sequence, shared by POST /api/account/delete (a member
// deleting their own account) and the admin member tools (offboarding).
// Returns { ok: true } or { ok: false, status, error }. See the route for the
// reasoning behind the order.

import { accountDeletionDecision } from "./accountDeletion.js";

const OPEN_ORDER_STATUSES = [
  "created",
  "awaiting_payment",
  "paid",
  "shipped",
  "delivered",
  "disputed",
];

function databaseFailure(userId, operation, error) {
  console.error(`delete-account: ${operation} failed for ${userId}:`, error);
  return { ok: false, status: 500, error: "Could not delete account." };
}

export async function deleteAccountAndData(admin, userId) {
  // These reads must all finish before the first mutation. Orders use
  // buyer_id/seller_id and transfer state from migration 0066; disputes use
  // order_disputes.status from migration 0073.
  let obligationResults;
  try {
    obligationResults = await Promise.all([
      admin
        .from("orders")
        .select("status")
        .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
        .in("status", OPEN_ORDER_STATUSES)
        .limit(1),
      admin
        .from("orders")
        .select("id")
        .eq("seller_id", userId)
        .eq("status", "completed")
        .is("stripe_transfer_id", null)
        .is("transferred_at", null)
        .not("stripe_charge_id", "is", null)
        .gt("seller_net_cents", 0)
        .limit(1),
      admin
        .from("order_disputes")
        .select("id,orders!inner(buyer_id,seller_id)")
        .eq("status", "open")
        .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`, { referencedTable: "orders" })
        .limit(1),
      admin
        .from("orders")
        .select("id")
        .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
        .limit(1),
      admin
        .from("seller_accounts")
        .select("user_id")
        .eq("user_id", userId)
        .limit(1),
      admin
        .from("order_email_log")
        .select("order_id")
        .eq("recipient_id", userId)
        .limit(1),
      admin
        .from("order_feedback")
        .select("order_id")
        .or(`subject_id.eq.${userId},author_id.eq.${userId},removed_by.eq.${userId}`)
        .limit(1),
    ]);
  } catch (err) {
    obligationResults = [{ error: err }];
  }

  const [
    openOrdersResult = {},
    transfersResult = {},
    disputesResult = {},
    ordersResult = {},
    sellerAccountsResult = {},
    orderEmailLogsResult = {},
    orderFeedbackResult = {},
  ] = obligationResults;
  const obligationError = obligationResults.find((result) => result?.error)?.error;
  const decision = accountDeletionDecision({
    openOrders: openOrdersResult.data,
    unpaidTransfers: transfersResult.data,
    openDisputes: disputesResult.data,
    orders: ordersResult.data,
    sellerAccounts: sellerAccountsResult.data,
    orderEmailLogs: orderEmailLogsResult.data,
    orderFeedback: orderFeedbackResult.data,
    checkError: obligationError,
  });
  if (!decision.allowed) {
    if (obligationError) {
      console.error(`delete-account: marketplace obligation check failed for ${userId}:`, obligationError);
    }
    return { ok: false, status: decision.status, error: decision.message };
  }

  // Delete user_collections first because they reference both auth.users and
  // comics. Do not continue to auth deletion if Supabase returns an error.
  try {
    const { error } = await admin.from("user_collections").delete().eq("user_id", userId);
    if (error) return databaseFailure(userId, "collection cleanup", error);
  } catch (err) {
    return databaseFailure(userId, "collection cleanup", err);
  }

  // comics rows this user created (via "+ Add manually" or a CSV import)
  // FK-reference auth.users.id via created_by, and comic_covers FK-reference
  // both comics.id and auth.users.id (uploaded_by) — either left behind
  // makes the auth.users delete below fail outright. Delete comic_covers
  // first (both by upload ownership and by owning comic), then the comics
  // rows themselves.
  try {
    const { data: ownComics, error: ownComicsError } = await admin
      .from("comics")
      .select("id")
      .eq("created_by", userId);
    if (ownComicsError) return databaseFailure(userId, "comic lookup", ownComicsError);
    const ownComicIds = (ownComics ?? []).map((c) => c.id);

    const { error: uploadedCoverError } = await admin.from("comic_covers").delete().eq("uploaded_by", userId);
    if (uploadedCoverError) return databaseFailure(userId, "uploaded cover cleanup", uploadedCoverError);
    if (ownComicIds.length > 0) {
      const { error: comicCoverError } = await admin.from("comic_covers").delete().in("comic_id", ownComicIds);
      if (comicCoverError) return databaseFailure(userId, "comic cover cleanup", comicCoverError);
    }
    const { error: comicsError } = await admin.from("comics").delete().eq("created_by", userId);
    if (comicsError) return databaseFailure(userId, "comic cleanup", comicsError);
  } catch (err) {
    return databaseFailure(userId, "comics/comic_covers cleanup", err);
  }

  // Best-effort: delete uploaded library covers under comic-covers/library/<collection_id>.*
  // (We don't track per-file ownership, so we'd need to enumerate; skipping
  // bulk-storage cleanup for v1 — orphans can be swept later by a cron.)

  // Profile row — has FK to auth.users.id, so deletion order matters in some
  // configurations. Delete profile FIRST, then auth row.
  try {
    const { error } = await admin.from("profiles").delete().eq("id", userId);
    if (error) return databaseFailure(userId, "profile delete", error);
  } catch (err) {
    return databaseFailure(userId, "profile delete", err);
  }

  // The hard requirement: remove the auth.users row.
  const { error: authError } = await admin.auth.admin.deleteUser(userId);
  if (authError) {
    console.error(`delete-account: auth.users delete failed for ${userId}:`, authError);
    return { ok: false, status: 500, error: authError.message ?? "Could not delete account." };
  }

  return { ok: true };
}
