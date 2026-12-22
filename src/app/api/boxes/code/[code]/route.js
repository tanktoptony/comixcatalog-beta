import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { normalizeBoxCode } from "@/lib/boxes";
import { getServiceClient } from "@/lib/supabase/service";

// GET /api/boxes/code/<code>
// What a scanned label opens. The owner gets the box (the page then shows
// their library filtered to it). Anyone else gets only the owner's
// username, never the box name, range or where it sits: a label can be in
// someone's home. -> { owner: true, box } | { owner: false, username }

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(req, { params }) {
  const { code: raw } = await params;
  const code = normalizeBoxCode(raw);
  if (!code) return NextResponse.json({ error: "No box has that code." }, { status: 404, headers: NO_STORE });

  const db = getServiceClient();
  const { data: box, error } = await db
    .from("collection_boxes")
    .select("id, user_id, number, name, range_note, place, code")
    .eq("code", code)
    .maybeSingle();
  if (error) {
    console.error("GET /api/boxes/code failed:", error.message);
    return NextResponse.json({ error: "Couldn't open that box." }, { status: 500, headers: NO_STORE });
  }
  if (!box) return NextResponse.json({ error: "No box has that code." }, { status: 404, headers: NO_STORE });

  const user = await getAuthedUser(req);
  if (user?.id === box.user_id) {
    const { user_id: _owner, ...own } = box;
    return NextResponse.json({ owner: true, box: own }, { headers: NO_STORE });
  }
  const { data: profile } = await db.from("profiles").select("username").eq("id", box.user_id).maybeSingle();
  return NextResponse.json({ owner: false, username: profile?.username ?? null }, { headers: NO_STORE });
}
