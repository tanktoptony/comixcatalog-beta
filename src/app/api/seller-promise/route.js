import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { getServiceClient } from "@/lib/supabase/service";
import { revalidateListings } from "@/lib/marketplace";
import { SELLER_PROMISE } from "@/lib/sellerPromise";
import { promiseTextSha256 } from "@/lib/sellerPromiseServer";

export const runtime = "nodejs";
// Postgres and PostgREST codes for a table or function that isn't there yet
// (before migration 0129).
const MISSING = new Set(["42P01", "42883", "PGRST202", "PGRST205"]);
const answer = (row, extra = {}) => ({ version: SELLER_PROMISE.version, date: SELLER_PROMISE.date, accepted_at: row?.accepted_at ?? null, ...extra });

export async function GET(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const sb = getServiceClient();
  const { data, error } = await sb.from("seller_promises").select("accepted_at").eq("user_id", user.id).eq("version", SELLER_PROMISE.version).maybeSingle();
  if (MISSING.has(error?.code)) return NextResponse.json(answer(null, { unavailable: true }));
  return NextResponse.json(answer(data));
}

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  if (body.version !== SELLER_PROMISE.version) return NextResponse.json({ error: "That Seller Promise version is no longer current." }, { status: 400 });
  const sb = getServiceClient();
  const { error } = await sb.from("seller_promises").upsert({ user_id: user.id, version: SELLER_PROMISE.version, text_sha256: promiseTextSha256() }, { onConflict: "user_id,version", ignoreDuplicates: true });
  if (MISSING.has(error?.code)) return NextResponse.json(answer(null, { unavailable: true }));
  if (error) return NextResponse.json({ error: "Could not save your agreement." }, { status: 500 });
  const { data, error: readError } = await sb.from("seller_promises").select("accepted_at").eq("user_id", user.id).eq("version", SELLER_PROMISE.version).maybeSingle();
  if (readError) return NextResponse.json({ error: "Could not read your agreement." }, { status: 500 });
  revalidateListings();
  return NextResponse.json(answer(data));
}
