import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { getAuthedUser } from "@/lib/authServer";
import { SALE_LIMITS } from "@/lib/sellerSales";
import { revalidateListings } from "@/lib/marketplace";
import { loadCollectorPlus } from "@/lib/collectorPlusServer";
import { canUseSellerTools, COLLECTOR_PLUS_REFUSALS } from "@/lib/collectorPlus";

// POST /api/listings/bulk-price { changes: [{ id, price_cents?, shipping_cents? }] }
// Saves a bulk price change the library planned with bulkPricePlan()
// (src/lib/sellerSales.js). Each change is checked again here: the seller's
// own draft or active listing, prices and shipping inside the listing
// limits, and no price change on a book that is in a sale right now.
const MAX = 500;

const okPrice = (v) => Number.isInteger(v) && v >= SALE_LIMITS.minPriceCents && v <= SALE_LIMITS.maxPriceCents;
const okShipping = (v) => Number.isInteger(v) && v >= 0 && v <= 100000;

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to change your prices." }, { status: 401 });
  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Couldn't read that request." }, { status: 400 });
  }
  const changes = Array.isArray(body?.changes) ? body.changes : [];
  if (!changes.length) return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
  if (changes.length > MAX) return NextResponse.json({ error: `Change up to ${MAX} books at a time.` }, { status: 400 });
  for (const c of changes) {
    if (!c || typeof c.id !== "string") return NextResponse.json({ error: "Couldn't read that request." }, { status: 400 });
    if ("price_cents" in c && !okPrice(c.price_cents)) return NextResponse.json({ error: "Prices run from $1 to $100,000." }, { status: 400 });
    if ("shipping_cents" in c && !okShipping(c.shipping_cents)) return NextResponse.json({ error: "Shipping runs from $0 to $1,000." }, { status: 400 });
  }

  const sb = getServiceClient();
  try {
    const { perks } = await loadCollectorPlus(sb, user);
    if (!canUseSellerTools(perks)) return NextResponse.json({ error: COLLECTOR_PLUS_REFUSALS.sellerTools, upgrade: true }, { status: 403 });
    const ids = [...new Set(changes.map((c) => c.id))];
    // sale_id exists only once migration 0126 is in; before that no book is on sale.
    let rows;
    const withSale = await sb.from("listings").select("id, sale_id, price_cents, shipping_cents")
      .eq("seller_id", user.id).in("status", ["draft", "active"]).in("id", ids);
    if (withSale.error?.code === "42703") {
      const plain = await sb.from("listings").select("id, price_cents, shipping_cents")
        .eq("seller_id", user.id).in("status", ["draft", "active"]).in("id", ids);
      if (plain.error) throw plain.error;
      rows = plain.data ?? [];
    } else {
      if (withSale.error) throw withSale.error;
      rows = withSale.data ?? [];
    }
    const mine = new Map(rows.map((r) => [r.id, r]));

    const skipped = [];
    const updates = [];
    const stamp = new Date().toISOString();
    for (const c of changes) {
      const row = mine.get(c.id);
      if (!row) { skipped.push({ id: c.id, reason: "not listed" }); continue; }
      const patch = {};
      if ("price_cents" in c) {
        if (row.sale_id) { skipped.push({ id: c.id, reason: "in a sale" }); continue; }
        patch.price_cents = c.price_cents;
      }
      if ("shipping_cents" in c) patch.shipping_cents = c.shipping_cents;
      if (patch.price_cents != null && row.price_cents == null && row.shipping_cents == null && patch.shipping_cents == null) {
        skipped.push({ id: c.id, reason: "needs a shipping price" });
        continue;
      }
      if (Object.keys(patch).length) updates.push({ id: c.id, patch });
    }
    let saved = 0;
    for (let i = 0; i < updates.length; i += 10) {
      const results = await Promise.all(updates.slice(i, i + 10).map(({ id, patch }) =>
        sb.from("listings").update({ ...patch, updated_at: stamp })
          .eq("id", id).eq("seller_id", user.id).in("status", ["draft", "active"])));
      for (const { error } of results) if (error) throw error;
      saved += results.length;
    }
    if (saved) revalidateListings();
    return NextResponse.json({ saved, skipped });
  } catch (err) {
    console.error("POST /api/listings/bulk-price failed:", err);
    return NextResponse.json({ error: "Couldn't save your prices. Please try again." }, { status: 500 });
  }
}
