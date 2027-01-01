// GET /api/admin/overview: the numbers on the /admin dashboard. Each count is
// independent; one that fails comes back null instead of failing the page.

import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { getServiceClient } from "@/lib/supabase/service";
import { TEST_ACCOUNT_USERNAMES } from "@/lib/traction";

export const dynamic = "force-dynamic";

async function count(query) {
  try {
    const { count: n, error } = await query;
    if (error) throw error;
    return n ?? 0;
  } catch (error) {
    console.warn("admin overview: count failed:", error?.message ?? error);
    return null;
  }
}

export async function GET(req) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const db = getServiceClient();
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const notTest = `(${TEST_ACCOUNT_USERNAMES.map((u) => `"${u}"`).join(",")})`;
  const head = { count: "exact", head: true };

  const [members, founders, newThisWeek, reviewQueue, openReports, ordersToWatch, approvedSellers, settings] = await Promise.all([
    count(db.from("profiles").select("id", head).not("username", "is", null).not("username", "in", notTest)),
    count(db.from("profiles").select("id", head).eq("is_founding_collector", true)),
    count(db.from("profiles").select("id", head).not("username", "is", null).not("username", "in", notTest).gte("created_at", weekAgo)),
    count(db.from("catalog_requests").select("id", head).eq("status", "open")),
    count(db.from("reports").select("id", head).eq("status", "open")),
    count(db.from("orders").select("id", head).in("status", ["paid", "disputed"])),
    count(db.from("marketplace_access").select("user_id", head)),
    db.from("marketplace_settings").select("mode").limit(1).maybeSingle().then((r) => r.data, () => null),
  ]);

  return NextResponse.json(
    { members, founders, founders_cap: 100, new_this_week: newThisWeek, review_queue: reviewQueue, open_reports: openReports, orders_to_watch: ordersToWatch, marketplace: { mode: settings?.mode ?? null, approved: approvedSellers } },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
