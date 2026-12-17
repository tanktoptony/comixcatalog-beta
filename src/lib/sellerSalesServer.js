// Server side of seller sales (migration 0126): create, end and announce.
// Relative imports only: scripts/lib/marketplaceSweep.js runs this under
// plain Node. Rules live in ./sellerSales.js.

import { saleAudience, saleNotificationLabel } from "./sellerSales.js";

export const SALE_COLUMNS = "id, seller_id, name, percent_off, starts_at, ends_at, listing_ids, status, announce, announced_at, listing_count, created_at";
// A seller's followers hear about at most one sale a week.
const ANNOUNCE_GAP_MS = 7 * 86400000;

function must({ data, error }) {
  if (error) throw error;
  return data;
}

// The seller's open sale (scheduled or live), or null.
export async function openSaleFor(db, sellerId) {
  return must(await db.from("seller_sales").select(SALE_COLUMNS)
    .eq("seller_id", sellerId).in("status", ["scheduled", "live"]).maybeSingle());
}

export async function startSale(db, saleId) {
  return must(await db.rpc("mkt_sale_start", { p_sale: saleId }));
}

export async function endSale(db, saleId, status = "ended") {
  return must(await db.rpc("mkt_sale_end", { p_sale: saleId, p_status: status }));
}

// Notification rows for a live sale's followers and wantlisters. Claims the
// sale first (announced_at), so two runs never announce it twice. Never
// throws: a failed announcement must not undo the sale.
export async function announceSale(db, saleId, { now = new Date(), log = console.log } = {}) {
  try {
    const claimed = must(await db.from("seller_sales").update({ announced_at: now.toISOString() })
      .eq("id", saleId).eq("status", "live").eq("announce", true).is("announced_at", null)
      .select(SALE_COLUMNS).maybeSingle());
    if (!claimed) return 0;
    const sale = claimed;

    const seller = must(await db.from("profiles").select("id, username, is_public, show_for_sale").eq("id", sale.seller_id).maybeSingle());
    // Buyers can't see a private seller's listings, so there's nothing to tell.
    if (!seller?.username || seller.is_public === false || seller.show_for_sale === false) return 0;

    const recent = must(await db.from("seller_sales").select("id")
      .eq("seller_id", sale.seller_id).neq("id", sale.id)
      .gte("announced_at", new Date(now.getTime() - ANNOUNCE_GAP_MS).toISOString()).limit(1));
    if (recent?.length) return 0;

    const listings = must(await db.from("listings").select("gcd_issue_id").eq("sale_id", sale.id).eq("status", "active").limit(2000));
    if (!listings?.length) return 0;
    const issueIds = [...new Set(listings.map((l) => Number(l.gcd_issue_id)).filter(Boolean))];

    const followers = must(await db.from("follows").select("follower_id").eq("followee_id", sale.seller_id).limit(5000)) ?? [];
    const wanters = [];
    for (let i = 0; i < issueIds.length; i += 200) {
      const rows = must(await db.from("user_collections").select("user_id")
        .eq("status", "wishlist").in("gcd_issue_id", issueIds.slice(i, i + 200)).limit(5000)) ?? [];
      wanters.push(...rows.map((r) => r.user_id));
    }
    const blocks = must(await db.from("user_blocks").select("blocker_id, blocked_id")
      .or(`blocker_id.eq.${sale.seller_id},blocked_id.eq.${sale.seller_id}`)) ?? [];

    const audience = saleAudience({
      sellerId: sale.seller_id,
      followerIds: followers.map((r) => r.follower_id),
      wantlisterIds: wanters,
      blockedPairs: blocks.map((r) => [r.blocker_id, r.blocked_id]),
    });
    if (!audience.length) return 0;
    const label = saleNotificationLabel(sale, listings.length);
    const url = `/marketplace?q=${encodeURIComponent(seller.username)}`;
    const rows = audience.map(({ userId, reason }) => ({
      user_id: userId,
      actor_id: sale.seller_id,
      kind: "seller_sale",
      url,
      label,
      excerpt: reason === "wantlist" ? "A book on your wantlist is in this sale." : null,
    }));
    for (let i = 0; i < rows.length; i += 500) must(await db.from("notifications").insert(rows.slice(i, i + 500)));
    log(`sale ${sale.id}: announced to ${rows.length}`);
    return rows.length;
  } catch (error) {
    console.error("sale announcement failed:", error?.message ?? error);
    return 0;
  }
}

// Every 15 minutes (marketplace sweep): end and start due sales, then
// announce the ones that just went live.
export async function runSalesSweep(db, { apply = true, now = new Date(), log = console.log } = {}) {
  if (!apply) {
    const due = must(await db.from("seller_sales").select("id, status")
      .or(`and(status.eq.live,ends_at.lte.${now.toISOString()}),and(status.eq.scheduled,starts_at.lte.${now.toISOString()})`)) ?? [];
    return { due: due.length, announced: 0 };
  }
  const result = must(await db.rpc("mkt_sales_sweep")) ?? {};
  const pending = must(await db.from("seller_sales").select("id")
    .eq("status", "live").eq("announce", true).is("announced_at", null).limit(50)) ?? [];
  let announced = 0;
  for (const row of pending) announced += await announceSale(db, row.id, { now, log });
  return { ...result, announced };
}
