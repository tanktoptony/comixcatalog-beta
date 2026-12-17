import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { getAuthedUser } from "@/lib/authServer";
import { endSale } from "@/lib/sellerSalesServer";
import { revalidateListings } from "@/lib/marketplace";

// DELETE /api/sales/:id ends the seller's sale now: prices go back to what
// they were (a scheduled sale is just called off).
export async function DELETE(req, { params }) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to end your sale." }, { status: 401 });
  const { id } = await params;
  const sb = getServiceClient();
  try {
    const { data: sale, error } = await sb.from("seller_sales").select("id, status")
      .eq("id", id).eq("seller_id", user.id).maybeSingle();
    if (error) throw error;
    if (!sale || !["scheduled", "live"].includes(sale.status)) {
      return NextResponse.json({ error: "That sale is already over." }, { status: 404 });
    }
    const restored = await endSale(sb, id, sale.status === "live" ? "ended" : "cancelled");
    revalidateListings();
    return NextResponse.json({ ok: true, restored });
  } catch (err) {
    console.error("DELETE /api/sales/[id] failed:", err);
    return NextResponse.json({ error: "Couldn't end your sale. Please try again." }, { status: 500 });
  }
}
