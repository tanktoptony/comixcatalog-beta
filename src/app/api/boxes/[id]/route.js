import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { validateBoxInput } from "@/lib/boxes";
import { getServiceClient } from "@/lib/supabase/service";

// PATCH  /api/boxes/<id>  { name?, range_note?, place? } -> { box }
// DELETE /api/boxes/<id>  -> { ok } (its copies stay in the library, out of any box)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "private, no-store" };

function jsonError(message, status) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

export async function PATCH(req, { params }) {
  const user = await getAuthedUser(req);
  if (!user) return jsonError("Sign in to edit a box.", 401);
  const { id } = await params;
  if (!UUID_RE.test(id ?? "")) return jsonError("Box not found.", 404);
  const body = await req.json().catch(() => null);
  const { value, error: inputError } = validateBoxInput(body, { partial: true });
  if (inputError) return jsonError(inputError, 400);

  const db = getServiceClient();
  const { data, error } = await db
    .from("collection_boxes")
    .update({ ...value, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", user.id)
    .select("id, number, name, range_note, place, code, created_at")
    .maybeSingle();
  if (error) {
    console.error("PATCH /api/boxes failed:", error.message);
    return jsonError("Couldn't save the box.", 500);
  }
  if (!data) return jsonError("Box not found.", 404);
  return NextResponse.json({ box: data }, { headers: NO_STORE });
}

export async function DELETE(req, { params }) {
  const user = await getAuthedUser(req);
  if (!user) return jsonError("Sign in to delete a box.", 401);
  const { id } = await params;
  if (!UUID_RE.test(id ?? "")) return jsonError("Box not found.", 404);

  const db = getServiceClient();
  const { data, error } = await db
    .from("collection_boxes")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id)
    .select("id");
  if (error) {
    console.error("DELETE /api/boxes failed:", error.message);
    return jsonError("Couldn't delete the box.", 500);
  }
  if (!data?.length) return jsonError("Box not found.", 404);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
