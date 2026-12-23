import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { partyOrder } from "@/lib/orderRoute";
import { getServiceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";

export async function GET(req, { params }) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getServiceClient();
  const order = await partyOrder(db, id, user.id);
  if (!order) return NextResponse.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  const { data: returnRecord, error } = await db.from("order_returns").select("label_path").eq("order_id", id).not("label_path", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error || !returnRecord?.label_path) return NextResponse.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  const { data: signed, error: signedError } = await db.storage.from("return-labels").createSignedUrl(returnRecord.label_path, 300);
  if (signedError || !signed?.signedUrl) return NextResponse.json({ error: "Could not load return label" }, { status: 500, headers: { "Cache-Control": "private, no-store" } });
  return NextResponse.json({ url: signed.signedUrl }, { headers: { "Cache-Control": "private, no-store" } });
}
