import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { MAX_MOVE } from "@/lib/boxes";
import { getServiceClient } from "@/lib/supabase/service";

// POST /api/boxes/move { collection_ids: [uuid], box_id: uuid | null }
// Puts the member's own copies in one of their boxes, or takes them out
// (box_id null). Only copies they own (owned or for sale) move; wantlist
// rows have no physical book. -> { moved }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 200;
const NO_STORE = { "Cache-Control": "private, no-store" };

function jsonError(message, status) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return jsonError("Sign in to move books.", 401);
  const body = await req.json().catch(() => ({}));
  const ids = Array.isArray(body?.collection_ids) ? [...new Set(body.collection_ids.map(String))] : [];
  if (!ids.length || ids.length > MAX_MOVE || ids.some((id) => !UUID_RE.test(id))) {
    return jsonError(`Send between 1 and ${MAX_MOVE} books.`, 400);
  }
  const boxId = body?.box_id ?? null;
  if (boxId !== null && !UUID_RE.test(String(boxId))) return jsonError("Box not found.", 404);

  const db = getServiceClient();
  try {
    if (boxId) {
      const { data: box, error } = await db
        .from("collection_boxes").select("id").eq("id", boxId).eq("user_id", user.id).maybeSingle();
      if (error) throw error;
      if (!box) return jsonError("Box not found.", 404);
    }
    let moved = 0;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data, error } = await db
        .from("user_collections")
        .update({ box_id: boxId })
        .eq("user_id", user.id)
        .in("id", ids.slice(i, i + CHUNK))
        .in("status", ["owned", "for_sale"])
        .select("id");
      if (error) throw error;
      moved += data?.length ?? 0;
    }
    return NextResponse.json({ moved }, { headers: NO_STORE });
  } catch (error) {
    console.error("POST /api/boxes/move failed:", error?.message ?? error);
    return jsonError("Couldn't move those books.", 500);
  }
}
