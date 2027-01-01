import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { getServiceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const db = getServiceClient();
  const [{ data: settings, error }, { data: access, error: accessError }] = await Promise.all([
    db.from("marketplace_settings").select("mode,updated_at,updated_by").eq("id", true).maybeSingle(),
    db.from("marketplace_access").select("user_id,granted_at,granted_by,note").order("granted_at", { ascending: false }),
  ]);
  if (error || accessError) return NextResponse.json({ error: "Could not load marketplace access" }, { status: 500 });
  const ids = (access ?? []).map((row) => row.user_id);
  const { data: profiles, error: profileError } = ids.length ? await db.from("profiles").select("id,username").in("id", ids) : { data: [], error: null };
  if (profileError) return NextResponse.json({ error: "Could not load approved members" }, { status: 500 });
  const names = new Map((profiles ?? []).map((row) => [row.id, row.username]));
  return NextResponse.json({ mode: settings?.mode ?? "approved", members: (access ?? []).map((row) => ({ ...row, username: names.get(row.user_id) ?? null })) });
}

export async function POST(req) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const body = await req.json().catch(() => null);
  if (!['approved', 'open'].includes(body?.mode)) return NextResponse.json({ error: "Invalid marketplace mode" }, { status: 400 });
  const { error } = await getServiceClient().from("marketplace_settings").update({ mode: body.mode, updated_at: new Date().toISOString(), updated_by: auth.admin.id }).eq("id", true);
  if (error) return NextResponse.json({ error: "Could not update marketplace mode" }, { status: 500 });
  return NextResponse.json({ mode: body.mode });
}
