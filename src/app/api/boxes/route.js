import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { boxLimitFor, makeBoxCode, nextBoxNumber, validateBoxInput } from "@/lib/boxes";
import { getServiceClient } from "@/lib/supabase/service";

// GET  /api/boxes  -> { boxes: [{ id, number, name, range_note, place, code, count }], limit }
// POST /api/boxes  { name, range_note?, place? } -> { box }
// The member's own boxes only. See src/lib/boxes.js and migration 0127.

const BOX_COLUMNS = "id, number, name, range_note, place, code, created_at";
const NO_STORE = { "Cache-Control": "private, no-store" };

function jsonError(message, status) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

async function boxCounts(db, userId) {
  const counts = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("user_collections")
      .select("id, box_id")
      .eq("user_id", userId)
      .not("box_id", "is", null)
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    for (const row of data ?? []) counts.set(row.box_id, (counts.get(row.box_id) ?? 0) + 1);
    if ((data?.length ?? 0) < 1000) break;
  }
  return counts;
}

async function profileLimit(db, userId) {
  const { data, error } = await db
    .from("profiles")
    .select("is_pro, is_founding_collector, membership_tier")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  return boxLimitFor(data);
}

export async function GET(req) {
  const user = await getAuthedUser(req);
  if (!user) return jsonError("Sign in to see your boxes.", 401);
  try {
    const db = getServiceClient();
    const [{ data, error }, counts, limit] = await Promise.all([
      db.from("collection_boxes").select(BOX_COLUMNS).eq("user_id", user.id).order("number"),
      boxCounts(db, user.id),
      profileLimit(db, user.id),
    ]);
    if (error) throw error;
    const boxes = (data ?? []).map((box) => ({ ...box, count: counts.get(box.id) ?? 0 }));
    return NextResponse.json({ boxes, limit }, { headers: NO_STORE });
  } catch (error) {
    console.error("GET /api/boxes failed:", error?.message ?? error);
    return jsonError("Couldn't load your boxes.", 500);
  }
}

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return jsonError("Sign in to make a box.", 401);
  const body = await req.json().catch(() => null);
  const { value, error: inputError } = validateBoxInput(body);
  if (inputError) return jsonError(inputError, 400);

  try {
    const db = getServiceClient();
    const limit = await profileLimit(db, user.id);
    // A retry covers the rare clash: a code someone already has, or the
    // same number taken by a box made in another tab a moment ago.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const { data: existing, error: listError } = await db
        .from("collection_boxes").select("number").eq("user_id", user.id);
      if (listError) throw listError;
      if ((existing?.length ?? 0) >= limit) {
        return jsonError(
          limit < 100
            ? `Free accounts hold ${limit} boxes. Collector+ and Founding Collectors get as many as they need.`
            : `You have ${limit} boxes, the most one account can hold.`,
          409
        );
      }
      const number = nextBoxNumber(existing?.map((row) => row.number));
      if (!number) return jsonError("No box numbers left.", 409);
      const { data, error } = await db
        .from("collection_boxes")
        .insert({ user_id: user.id, number, code: makeBoxCode(randomBytes), ...value })
        .select(BOX_COLUMNS)
        .single();
      if (!error) return NextResponse.json({ box: { ...data, count: 0 } }, { status: 201, headers: NO_STORE });
      if (error.code !== "23505") throw error;
    }
    return jsonError("Couldn't make the box. Try again.", 503);
  } catch (error) {
    console.error("POST /api/boxes failed:", error?.message ?? error);
    return jsonError("Couldn't make the box.", 500);
  }
}
