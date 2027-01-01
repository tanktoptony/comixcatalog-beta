import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { getServiceClient } from "@/lib/supabase/service";

export async function POST(req) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const body = await req.json().catch(() => null);
  const username = String(body?.username ?? "").trim();
  if (!username) return NextResponse.json({ error: "Username is required" }, { status: 400 });
  const db = getServiceClient();
  const { data: profile, error: profileError } = await db.from("profiles").select("id,username").ilike("username", username.replace(/[\\%_]/g, (c) => `\\${c}`)).limit(2);
  if (profileError) return NextResponse.json({ error: "Could not find that member" }, { status: 500 });
  if (!profile?.length) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  if (profile.length > 1) return NextResponse.json({ error: "That username is not unique" }, { status: 409 });
  const { error } = await db.from("marketplace_access").upsert({ user_id: profile[0].id, granted_by: auth.admin.id, note: String(body?.note ?? "").trim() || null }, { onConflict: "user_id" });
  if (error) return NextResponse.json({ error: "Could not approve that member" }, { status: 500 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const body = await req.json().catch(() => null);
  if (!body?.user_id) return NextResponse.json({ error: "User id is required" }, { status: 400 });
  const { error } = await getServiceClient().from("marketplace_access").delete().eq("user_id", body.user_id);
  if (error) return NextResponse.json({ error: "Could not remove access" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
