import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { getAuthedUser } from "@/lib/authServer";
import { shippingError, validateListingEdit } from "@/lib/listingEdit";
import { revalidateListings } from "@/lib/marketplace";

// PATCH /api/listings/:id
// The seller edits their own listing: price, shipping, offers, condition,
// condition notes, restored/signed. Listings have no user write policies (migration
// 0031), so every change goes through here: the caller must own the
// listing, it must still be draft or active (a reserved or sold listing is
// frozen), and the fields are validated by src/lib/listingEdit.js.
export async function PATCH(req, { params }) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Sign in to edit your listing." }, { status: 401 });

  const { id } = await params;
  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Couldn't read that request." }, { status: 400 });
  }
  const { patch, error: invalid } = validateListingEdit(body);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  const sb = getServiceClient();
  try {
    const { data: current, error: readError } = await sb
      .from("listings")
      .select("price_cents, shipping_cents")
      .eq("id", id)
      .eq("seller_id", user.id)
      .maybeSingle();
    if (readError) throw readError;
    if (!current) return NextResponse.json({ error: "That listing can't be edited right now." }, { status: 404 });
    const needsShipping = shippingError(patch, current);
    if (needsShipping) return NextResponse.json({ error: needsShipping }, { status: 400 });

    const COLUMNS = "id, collection_id, price_cents, shipping_cents, accepts_offers, condition, condition_notes, restored, signed";
    const save = (fields, columns) => sb
      .from("listings")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("seller_id", user.id)
      .in("status", ["draft", "active"])
      .select(columns)
      .maybeSingle();
    // A price typed in by hand during a sale is the book's new price: it
    // leaves the sale, and the sale's end won't put the old price back
    // (migration 0126). The defect checklist arrives with migration 0129.
    // Before either exists Postgres answers 42703, so drop the newest
    // columns first, then the sale ones. Forms send the price with every
    // save, so only a changed price counts.
    const leavesSale = "price_cents" in patch && patch.price_cents !== current.price_cents;
    const { defects: _defects, ...withoutDefects } = patch;
    const attempts = [
      [{ ...patch, ...(leavesSale ? { sale_id: null, regular_price_cents: null } : {}) }, `${COLUMNS}, defects`],
      [{ ...withoutDefects, ...(leavesSale ? { sale_id: null, regular_price_cents: null } : {}) }, COLUMNS],
      [withoutDefects, COLUMNS],
    ];
    let data, error;
    for (const [fields, columns] of attempts) {
      ({ data, error } = await save(fields, columns));
      if (error?.code !== "42703") break;
    }
    if (error) throw error;
    // Not yours, gone, or mid-checkout: same answer either way.
    if (!data) return NextResponse.json({ error: "That listing can't be edited right now." }, { status: 404 });
    // The condition belongs to the copy: write it to the collection row too,
    // or the library's next grade save would put the old one back.
    if ("condition" in patch) {
      const { error: copyError } = await sb
        .from("user_collections")
        .update({ condition: patch.condition })
        .eq("id", data.collection_id)
        .eq("user_id", user.id);
      if (copyError) throw copyError;
    }
    revalidateListings();
    return NextResponse.json({ listing: data });
  } catch (err) {
    console.error("PATCH /api/listings/[id] failed:", err);
    return NextResponse.json({ error: "Couldn't save your listing. Please try again." }, { status: 500 });
  }
}
