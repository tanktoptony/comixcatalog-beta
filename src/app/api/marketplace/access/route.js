import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { getMarketplaceAccess } from "@/lib/marketplaceAccess";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const user = await getAuthedUser(req);
  const result = user ? await getMarketplaceAccess(user.id) : { mode: "approved", allowed: false };
  return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
}
