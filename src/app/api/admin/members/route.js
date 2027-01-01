// GET /api/admin/members?q=<part of a username>  or  ?days=30 (new members).
// Each row: profile flags, login state (email confirmed, last sign-in,
// suspended), marketplace access and books owned.

import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { getServiceClient } from "@/lib/supabase/service";
import { escapeLike } from "@/lib/adminMembers";
import { MEMBER_PROFILE_COLUMNS, summarizeMembers } from "@/lib/adminMembersServer";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim().replace(/^@/, "");
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days")) || 30));
  const db = getServiceClient();

  try {
    let query = db.from("profiles").select(MEMBER_PROFILE_COLUMNS).not("username", "is", null);
    if (q) query = query.ilike("username", `%${escapeLike(q)}%`).order("username").limit(25);
    else query = query.gte("created_at", new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()).order("created_at", { ascending: false }).limit(150);
    const { data, error } = await query;
    if (error) throw error;
    const members = await summarizeMembers(db, data ?? []);
    return NextResponse.json({ members, q, days }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("admin members: load failed:", error);
    return NextResponse.json({ error: "Could not load members" }, { status: 500 });
  }
}
