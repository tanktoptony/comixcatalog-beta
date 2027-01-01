import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { getMarketplaceAccess } from "@/lib/marketplaceAccess";
import { canUseCheckout } from "@/lib/marketplaceFlags";
import { sellerBlockMessage } from "@/lib/sellerStanding";
import { getServiceClient } from "@/lib/supabase/service";
import { PHOTO_RULE, SELLER_PROMISE, inPhotoGrace } from "@/lib/sellerPromise";

export const runtime = "nodejs";
// Postgres and PostgREST codes for a table or function that isn't there yet
// (before migration 0129).
const MISSING = new Set(["42P01", "42883", "PGRST202", "PGRST205"]);

export async function GET(req, { params }) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canUseCheckout(user.id) || !(await getMarketplaceAccess(user.id)).allowed) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { id } = await params;
  const supabase = getServiceClient();
  let { data: listing, error } = await supabase.from("listings").select("id,seller_id,created_at,slab_company,defects").eq("id", id).maybeSingle();
  if (error?.code === "42703") ({ data: listing, error } = await supabase.from("listings").select("id,seller_id,created_at,slab_company").eq("id", id).maybeSingle());
  if (error) return NextResponse.json({ error: "Could not load listing" }, { status: 500 });
  if (!listing || listing.seller_id !== user.id) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { data: block, error: rpcError } = await supabase.rpc("mkt_listing_checkout_block", { p_listing: id });
  if (rpcError) return NextResponse.json({ error: "Could not check this listing" }, { status: 500 });
  // The editor's Buy now checklist. Left out until migration 0129 exists
  // (no seller_promises table, no photo gaps function), so the editor never
  // offers an agreement it can't save or calls missing photos "all in".
  let checklist = null;
  const [{ data: promise, error: promiseError }, { data: photoGaps, error: gapsError }] = await Promise.all([
    supabase.from("seller_promises").select("accepted_at").eq("user_id", listing.seller_id).eq("version", SELLER_PROMISE.version).maybeSingle(),
    supabase.rpc("mkt_listing_photo_gaps", { p_listing: id }),
  ]);
  if (!promiseError && !gapsError && Array.isArray(photoGaps)) {
    const slabbed = Boolean(String(listing.slab_company ?? "").trim());
    checklist = {
      promiseAccepted: Boolean(promise?.accepted_at),
      photoGaps,
      defectsReviewed: slabbed ? null : listing.defects != null,
      graceUntil: inPhotoGrace(listing.created_at) ? PHOTO_RULE.graceUntil : null,
    };
  } else if (![promiseError?.code, gapsError?.code].some((code) => MISSING.has(code))) {
    console.error("checkout checklist failed:", promiseError || gapsError);
  }
  return NextResponse.json({ block, message: sellerBlockMessage(block), checklist });
}
