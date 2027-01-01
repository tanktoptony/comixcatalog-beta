import { after, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { getAuthedUser } from "@/lib/authServer";
import { validateSale } from "@/lib/sellerSales";
import { announceSale, openSaleFor, SALE_COLUMNS, startSale } from "@/lib/sellerSalesServer";
import { revalidateListings } from "@/lib/marketplace";
import { loadCollectorPlus } from "@/lib/collectorPlusServer";
import { canUseSellerTools, COLLECTOR_PLUS_REFUSALS } from "@/lib/collectorPlus";

// Seller sales (migration 0126). GET: the seller's open sale and their last
// few. POST: start or schedule one. One open sale per seller; prices drop
// in the database when it starts and come back when it ends.

const missingTable = (error) => ["42P01", "PGRST205", "42883", "PGRST202"].includes(error?.code);
const unavailable = () => NextResponse.json({ error: "Sales aren't switched on yet.", unavailable: true }, { status: 503 });

export async function GET(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to see your sales." }, { status: 401 });
  const sb = getServiceClient();
  const { data, error } = await sb.from("seller_sales").select(SALE_COLUMNS)
    .eq("seller_id", user.id).order("created_at", { ascending: false }).limit(10);
  if (error) {
    if (missingTable(error)) return unavailable();
    console.error("GET /api/sales failed:", error);
    return NextResponse.json({ error: "Couldn't load your sales." }, { status: 500 });
  }
  const open = (data ?? []).find((s) => s.status === "scheduled" || s.status === "live") ?? null;
  return NextResponse.json({ open, recent: (data ?? []).filter((s) => s !== open).slice(0, 5) });
}

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to run a sale." }, { status: 401 });
  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Couldn't read that request." }, { status: 400 });
  }
  const now = new Date();
  const { sale, startsNow, error: invalid } = validateSale(body, now);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  const sb = getServiceClient();
  try {
    // Collector+ once memberships are on sale. Ending a sale (DELETE) stays open to everyone.
    const { perks } = await loadCollectorPlus(sb, user);
    if (!canUseSellerTools(perks)) return NextResponse.json({ error: COLLECTOR_PLUS_REFUSALS.sellerTools, upgrade: true }, { status: 403 });
    let existing;
    try {
      existing = await openSaleFor(sb, user.id);
    } catch (error) {
      if (missingTable(error)) return unavailable();
      throw error;
    }
    if (existing) return NextResponse.json({ error: "You already have a sale on. End it before starting another." }, { status: 409 });

    // Only the seller's own priced books, still listed, can go in a sale.
    let q = sb.from("listings").select("id", { count: "exact", head: true })
      .eq("seller_id", user.id).in("status", ["draft", "active"]).not("price_cents", "is", null);
    if (sale.listing_ids) q = q.in("id", sale.listing_ids);
    const { count, error: countError } = await q;
    if (countError) throw countError;
    if (!count) return NextResponse.json({ error: "Set a price on at least one listed book first." }, { status: 400 });

    const { data: created, error: insertError } = await sb.from("seller_sales")
      .insert({ ...sale, seller_id: user.id }).select(SALE_COLUMNS).single();
    if (insertError) {
      if (insertError.code === "23505") return NextResponse.json({ error: "You already have a sale on. End it before starting another." }, { status: 409 });
      throw insertError;
    }

    let result = created;
    if (startsNow) {
      await startSale(sb, created.id);
      revalidateListings();
      const { data: fresh } = await sb.from("seller_sales").select(SALE_COLUMNS).eq("id", created.id).maybeSingle();
      result = fresh ?? created;
      if (result.status === "live" && result.announce) after(() => announceSale(sb, created.id));
    }
    return NextResponse.json({ sale: result });
  } catch (err) {
    console.error("POST /api/sales failed:", err);
    return NextResponse.json({ error: "Couldn't start your sale. Please try again." }, { status: 500 });
  }
}
