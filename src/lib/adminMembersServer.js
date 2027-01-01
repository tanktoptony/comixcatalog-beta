// Server reads for the admin member tools. Service role only; callers gate
// with requireAdmin.

import { memberSummary } from "./adminMembers.js";

export const MEMBER_PROFILE_COLUMNS = "id, username, display_name, created_at, is_public, is_founding_collector, is_pro, is_patron, membership_tier, signup_source, signup_medium, signup_campaign, stripe_customer_id";

// Every login, keyed by id. A few hundred members fit in one page of 1,000.
export async function loadAuthUsers(db) {
  const byId = new Map();
  for (let page = 1; page < 50; page += 1) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const users = data?.users ?? [];
    for (const u of users) byId.set(u.id, u);
    if (users.length < 1000) break;
  }
  return byId;
}

export async function ownedCount(db, userId) {
  const { count, error } = await db.from("user_collections").select("id", { count: "exact", head: true }).eq("user_id", userId).in("status", ["owned", "for_sale"]);
  if (error) return null;
  return count ?? 0;
}

export async function summarizeMembers(db, profiles) {
  if (!profiles.length) return [];
  const ids = profiles.map((p) => p.id);
  const [authUsers, access, counts] = await Promise.all([
    loadAuthUsers(db),
    db.from("marketplace_access").select("user_id").in("user_id", ids),
    Promise.all(ids.map((id) => ownedCount(db, id))),
  ]);
  if (access.error) throw access.error;
  const allowed = new Set((access.data ?? []).map((r) => r.user_id));
  return profiles.map((p, i) => memberSummary(p, authUsers.get(p.id), { marketplaceAllowed: allowed.has(p.id), ownedCount: counts[i] }));
}
