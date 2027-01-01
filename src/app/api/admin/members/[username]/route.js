// GET  /api/admin/members/<username>: everything about one member for the
//      admin member page (login, flags, counts, their latest notes to Tony,
//      book requests).
// POST /api/admin/members/<username>: one action, { action, value, confirm }:
//      pro / patron (true|false), founding (grant through claim_founding_pass,
//      which keeps the 100 cap and one pass per inbox), marketplace
//      (true|false), suspend (true|false: blocks sign-in, reversible),
//      delete (confirm = username; the same sequence as a member deleting
//      their own account, refused while marketplace records exist).

import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { getServiceClient } from "@/lib/supabase/service";
import { ADMIN_ID } from "@/lib/admin";
import { actionAllowedOn, escapeLike, memberSummary, parseMemberAction, SUSPEND_DURATION } from "@/lib/adminMembers";
import { MEMBER_PROFILE_COLUMNS } from "@/lib/adminMembersServer";
import { deleteAccountAndData } from "@/lib/accountDeletionServer";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "private, no-store" };

async function findProfile(db, username) {
  const { data, error } = await db.from("profiles").select(MEMBER_PROFILE_COLUMNS).ilike("username", escapeLike(username)).limit(2);
  if (error) throw error;
  if (!data?.length) return { status: 404, error: "Member not found" };
  if (data.length > 1) return { status: 409, error: "That username is not unique" };
  return { profile: data[0] };
}

async function countOf(query) {
  const { count, error } = await query;
  return error ? null : count ?? 0;
}

export async function GET(req, { params }) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const { username } = await params;
  const db = getServiceClient();
  try {
    const found = await findProfile(db, decodeURIComponent(username));
    if (found.error) return NextResponse.json({ error: found.error }, { status: found.status });
    const p = found.profile;
    const head = { count: "exact", head: true };
    const copies = (status) => countOf(db.from("user_collections").select("id", head).eq("user_id", p.id).in("status", status));
    const [authRes, access, owned, wanted, forSale, listings, boxes, lists, scans, messages, requests] = await Promise.all([
      db.auth.admin.getUserById(p.id),
      db.from("marketplace_access").select("granted_at, note").eq("user_id", p.id).maybeSingle(),
      copies(["owned", "for_sale"]),
      copies(["wishlist"]),
      copies(["for_sale"]),
      countOf(db.from("listings").select("id", head).eq("seller_id", p.id).in("status", ["active", "reserved", "draft"])),
      countOf(db.from("collection_boxes").select("id", head).eq("user_id", p.id)),
      countOf(db.from("collector_lists").select("id", head).eq("user_id", p.id)),
      countOf(db.from("cover_scans").select("id", head).eq("user_id", p.id)),
      db.from("messages").select("id, body, created_at").eq("sender_id", p.id).eq("recipient_id", ADMIN_ID).eq("is_system", false).order("created_at", { ascending: false }).limit(5),
      db.from("catalog_requests").select("id, title, issue_number, year, status, created_at").eq("user_id", p.id).order("created_at", { ascending: false }).limit(5),
    ]);
    const authUser = authRes?.data?.user ?? null;
    const member = memberSummary(p, authUser, { marketplaceAllowed: Boolean(access.data), ownedCount: owned });
    return NextResponse.json({
      member: {
        ...member,
        display_name: p.display_name ?? null,
        membership_tier: p.membership_tier ?? null,
        signup_medium: p.signup_medium ?? null,
        has_stripe_customer: Boolean(p.stripe_customer_id),
        auth_created_at: authUser?.created_at ?? null,
        email_confirmed_at: authUser?.email_confirmed_at ?? null,
        marketplace_granted_at: access.data?.granted_at ?? null,
        marketplace_note: access.data?.note ?? null,
        is_admin: p.id === ADMIN_ID,
        counts: { owned, wanted, for_sale: forSale, listings, boxes, lists, scans },
        messages: messages.data ?? [],
        requests: requests.data ?? [],
      },
    }, { headers: NO_STORE });
  } catch (error) {
    console.error("admin member: load failed:", error);
    return NextResponse.json({ error: "Could not load that member" }, { status: 500 });
  }
}

export async function POST(req, { params }) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const { username: raw } = await params;
  const db = getServiceClient();
  const found = await findProfile(db, decodeURIComponent(raw)).catch(() => ({ status: 500, error: "Could not find that member" }));
  if (found.error) return NextResponse.json({ error: found.error }, { status: found.status });
  const p = found.profile;
  const body = await req.json().catch(() => ({}));
  const parsed = parseMemberAction(body, p.username);
  if (parsed.error) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { action, value } = parsed;
  if (!actionAllowedOn(action, p.id, ADMIN_ID)) return NextResponse.json({ error: "Not on the admin account" }, { status: 400 });

  const fail = (what, error) => {
    console.error(`admin member ${action} for ${p.username}: ${what}`, error);
    return NextResponse.json({ error: `Could not ${what}` }, { status: 500 });
  };

  if (action === "pro" || action === "patron") {
    const field = action === "pro" ? "is_pro" : "is_patron";
    const { error } = await db.from("profiles").update({ [field]: value }).eq("id", p.id);
    if (error) return fail(`update ${action}`, error);
    return NextResponse.json({ ok: true, message: `${action === "pro" ? "Pro" : "Patron badge"} ${value ? "on" : "off"} for @${p.username}` });
  }
  if (action === "founding") {
    const { data, error } = await db.rpc("claim_founding_pass", { p_user_id: p.id });
    if (error) return fail("give the founding pass", error);
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.already) return NextResponse.json({ ok: true, message: `@${p.username} already has founding pass #${row.pass_number}` });
    if (!row?.claimed) {
      const why = row?.remaining === 0 ? "all 100 passes are claimed" : "another account with the same inbox already has one";
      return NextResponse.json({ error: `No pass given: ${why}` }, { status: 409 });
    }
    return NextResponse.json({ ok: true, message: `@${p.username} is founder #${row.pass_number} (${row.remaining} left)` });
  }
  if (action === "marketplace") {
    const { error } = value
      ? await db.from("marketplace_access").upsert({ user_id: p.id, granted_by: auth.admin.id, note: "approved from the member page" }, { onConflict: "user_id" })
      : await db.from("marketplace_access").delete().eq("user_id", p.id);
    if (error) return fail("change marketplace access", error);
    return NextResponse.json({ ok: true, message: `Marketplace ${value ? "approved" : "removed"} for @${p.username}` });
  }
  if (action === "suspend") {
    const { error } = await db.auth.admin.updateUserById(p.id, { ban_duration: value ? SUSPEND_DURATION : "none" });
    if (error) return fail(value ? "suspend sign-in" : "restore sign-in", error);
    return NextResponse.json({ ok: true, message: value ? `@${p.username} can no longer sign in` : `@${p.username} can sign in again` });
  }
  if (action === "delete") {
    const result = await deleteAccountAndData(db, p.id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    console.warn(`admin member: deleted account @${p.username} (${p.id})`);
    return NextResponse.json({ ok: true, deleted: true, message: `@${p.username}'s account was deleted` });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
