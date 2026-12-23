import { validateDefects } from "./sellerPromise.js";

// What a seller can change on their own listing, and the rules for it.
// Pure, so the API route and the editor share it and `node --test` covers it.
// Limits mirror the listings table's CHECK constraints (migration 0031):
// price $1 to $100,000, shipping $0 to $1,000, notes up to 2,000 characters.

export const LIMITS = { minPrice: 1, maxPrice: 100000, maxShipping: 1000, maxNotes: 2000 };

// Raw grades, worst to best, as the library's grade editor stores them.
// Buy now needs one of these or a slab grade (migration 0093).
export const RAW_CONDITIONS = ["Poor", "Fair", "Good", "Very Good", "Fine", "Very Fine", "Near Mint", "Mint"];

// "$1,250.50" / "1250.5" / 1250.5 -> 125050 cents. "" / null -> null.
// Anything else -> NaN so the caller can say what's wrong.
export function toCents(value) {
  if (value == null) return null;
  const s = String(value).trim().replace(/[$,\s]/g, "");
  if (s === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}

// Checkout charges $0 shipping when none is set, so a priced listing needs a
// shipping price; 0 is a real answer (free shipping). `current` is the saved
// row. Listings priced before this rule (2026-11) can still change other
// fields, and their price, without it.
export const SHIPPING_NEEDED = "Add a shipping price so buyers see the full cost. Use 0 for free shipping.";
export function shippingError(patch, current = {}) {
  const price = "price_cents" in patch ? patch.price_cents : current.price_cents;
  const shipping = "shipping_cents" in patch ? patch.shipping_cents : current.shipping_cents;
  if (price == null || shipping != null) return null;
  const clearing = "shipping_cents" in patch;
  const pricing = "price_cents" in patch && current.price_cents == null;
  return clearing || pricing ? SHIPPING_NEEDED : null;
}

// Body from the editor -> { patch } ready for the listings table, or
// { error } with a message a seller can act on. Only known fields pass.
export function validateListingEdit(body) {
  const b = body && typeof body === "object" ? body : {};
  const patch = {};

  if ("price" in b) {
    const c = toCents(b.price);
    if (Number.isNaN(c)) return { error: "Price should be a dollar amount, like 25 or 25.50." };
    if (c != null && (c < LIMITS.minPrice * 100 || c > LIMITS.maxPrice * 100)) {
      return { error: `Price has to be between $${LIMITS.minPrice} and $${LIMITS.maxPrice.toLocaleString("en-US")}.` };
    }
    patch.price_cents = c;
  }

  if ("shipping" in b) {
    const c = toCents(b.shipping);
    if (Number.isNaN(c)) return { error: "Shipping should be a dollar amount, like 5 or 4.50." };
    if (c != null && c > LIMITS.maxShipping * 100) return { error: `Shipping can't be more than $${LIMITS.maxShipping}.` };
    patch.shipping_cents = c;
  }

  if ("acceptsOffers" in b) patch.accepts_offers = Boolean(b.acceptsOffers);
  if ("restored" in b) patch.restored = Boolean(b.restored);
  if ("signed" in b) patch.signed = Boolean(b.signed);
  if ("defects" in b) {
    const checked = validateDefects(b.defects);
    if (checked.error) return checked;
    patch.defects = checked.defects;
  }

  // Lives on the collection row; the route copies it there so the library
  // and the listing agree. Blank clears it.
  if ("condition" in b) {
    const condition = b.condition == null ? "" : String(b.condition).trim();
    if (condition && !RAW_CONDITIONS.includes(condition)) return { error: "Pick a condition from the list." };
    patch.condition = condition || null;
  }

  if ("conditionNotes" in b) {
    const notes = b.conditionNotes == null ? "" : String(b.conditionNotes).trim();
    if (notes.length > LIMITS.maxNotes) return { error: `Condition notes are capped at ${LIMITS.maxNotes.toLocaleString("en-US")} characters.` };
    patch.condition_notes = notes || null;
  }

  // A listing with no price has to take offers, or nobody could buy it.
  if (patch.price_cents === null && patch.accepts_offers === false) {
    return { error: "Without a price, buyers need to be able to make an offer." };
  }

  if (Object.keys(patch).length === 0) return { error: "Nothing to save." };
  return { patch };
}
