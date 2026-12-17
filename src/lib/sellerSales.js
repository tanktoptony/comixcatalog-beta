// Sales and bulk price changes for sellers (Dec 2026, Tony: "maybe a user
// wants to put their books on sale for a couple weeks or offer a black
// friday sale... and send that message!"). Pure rules, shared by the
// library's Prices and sales panel, /api/sales and /api/listings/bulk-price.
// The database side (migration 0126): a sale marks listing prices down when
// it starts and puts them back when it ends, so checkout keeps reading
// listings.price_cents and no money code changed.

export const SALE_LIMITS = {
  minPercent: 5,
  maxPercent: 90,
  maxDays: 60,
  maxName: 60,
  maxListings: 2000,
  minPriceCents: 100,
  maxPriceCents: 10000000,
};

export const SALE_NAMES = ["Black Friday sale", "Holiday sale", "Weekend sale", "Clearance sale", "New Year sale"];
export const SALE_PERCENTS = [10, 15, 20, 25, 30, 40, 50];

const DAY = 86400000;

// The price a listing sells at during a sale: whole cents, never under $1.
export function salePriceCents(priceCents, percentOff) {
  const cents = Number(priceCents);
  const pct = Number(percentOff);
  if (!Number.isFinite(cents) || !Number.isFinite(pct)) return null;
  return Math.max(SALE_LIMITS.minPriceCents, Math.round((cents * (100 - pct)) / 100));
}

function parseTime(value) {
  if (value == null || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? NaN : date;
}

// Body from the panel -> { sale } ready for seller_sales, or { error } a
// seller can act on. starts_at empty or in the past means now.
export function validateSale(body, now = new Date()) {
  const b = body && typeof body === "object" ? body : {};
  const name = String(b.name ?? "").replace(/\s+/g, " ").trim();
  if (!name) return { error: "Give your sale a name, like Black Friday sale." };
  if (name.length > SALE_LIMITS.maxName) return { error: `Keep the name under ${SALE_LIMITS.maxName} characters.` };

  const percent = Number(b.percentOff);
  if (!Number.isInteger(percent) || percent < SALE_LIMITS.minPercent || percent > SALE_LIMITS.maxPercent) {
    return { error: `Pick a discount from ${SALE_LIMITS.minPercent}% to ${SALE_LIMITS.maxPercent}% off.` };
  }

  const startsRaw = parseTime(b.startsAt);
  if (Number.isNaN(startsRaw)) return { error: "That start date doesn't look right." };
  const endsAt = parseTime(b.endsAt);
  if (!endsAt || Number.isNaN(endsAt)) return { error: "Pick when the sale ends." };
  const startsAt = !startsRaw || startsRaw < now ? now : startsRaw;
  if (startsAt - now > 90 * DAY) return { error: "Sales can be set up to 90 days ahead." };
  if (endsAt <= startsAt) return { error: "The sale has to end after it starts." };
  if (endsAt - startsAt < 60 * 60 * 1000) return { error: "A sale runs at least an hour." };
  if (endsAt - startsAt > SALE_LIMITS.maxDays * DAY) return { error: `A sale can run up to ${SALE_LIMITS.maxDays} days.` };

  let listingIds = null;
  if (Array.isArray(b.listingIds)) {
    const ids = [...new Set(b.listingIds.map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
    if (!ids.length) return { error: "Pick at least one book for the sale." };
    if (ids.length > SALE_LIMITS.maxListings) return { error: `A sale can cover up to ${SALE_LIMITS.maxListings} books.` };
    listingIds = ids;
  }

  return {
    sale: {
      name,
      percent_off: percent,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      listing_ids: listingIds,
      announce: b.announce !== false,
    },
    startsNow: startsAt.getTime() === now.getTime(),
  };
}

export function shortDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// "Black Friday sale: 20% off through Dec 1"
export function saleHeadline(sale) {
  if (!sale) return "";
  return `${sale.name}: ${sale.percent_off}% off through ${shortDate(sale.ends_at)}`;
}

// The notification label for followers and wantlisters.
export function saleNotificationLabel(sale, count) {
  const books = Number(count) > 0 ? ` ${count} book${Number(count) === 1 ? "" : "s"}` : "";
  return `${sale.name}, ${sale.percent_off}% off${books} through ${shortDate(sale.ends_at)}`.slice(0, 300);
}

// Who hears about a sale: followers and members with one of the books on
// their wantlist, each once, never the seller and never across a block.
export function saleAudience({ sellerId, followerIds = [], wantlisterIds = [], blockedPairs = [] }) {
  const blocked = new Set();
  for (const [a, b] of blockedPairs) {
    if (String(a) === String(sellerId)) blocked.add(String(b));
    if (String(b) === String(sellerId)) blocked.add(String(a));
  }
  const out = new Map();
  for (const id of wantlisterIds) out.set(String(id), "wantlist");
  for (const id of followerIds) out.set(String(id), out.get(String(id)) ?? "follower");
  out.delete(String(sellerId));
  for (const id of blocked) out.delete(id);
  return [...out.entries()].map(([userId, reason]) => ({ userId, reason }));
}

// Bulk price change: one rule over the chosen listings.
//   { mode: "percent", value: -10 }  lower every price 10%
//   { mode: "guide", value: 90 }     price each at 90% of its guide value
//   { mode: "price", value: "5" }    the same price for all
//   shipping: "4.50"                 optional, set shipping on all
// Returns { changes: [{ id, price_cents?, shipping_cents? }], skipped: [{ id, reason }] }
// or { error }. Prices round to whole cents, kept inside the listing limits.
export function bulkPricePlan(listings, rule) {
  const r = rule && typeof rule === "object" ? rule : {};
  const mode = r.mode ?? null;
  let shippingCents;
  if (r.shipping != null && r.shipping !== "") {
    const s = String(r.shipping).trim().replace(/[$,\s]/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return { error: "Shipping should be a dollar amount, like 4 or 4.50. Use 0 for free shipping." };
    shippingCents = Math.round(Number(s) * 100);
    if (shippingCents > 100000) return { error: "Shipping can't be more than $1,000." };
  }
  if (!mode && shippingCents == null) return { error: "Choose a price change or a shipping price." };

  let value = null;
  if (mode === "percent") {
    value = Number(r.value);
    if (!Number.isFinite(value) || value === 0 || value < -90 || value > 500) return { error: "Pick a change from -90% to +500%." };
  } else if (mode === "guide") {
    value = Number(r.value);
    if (!Number.isFinite(value) || value < 10 || value > 300) return { error: "Pick from 10% to 300% of the guide value." };
  } else if (mode === "price") {
    const s = String(r.value ?? "").trim().replace(/[$,\s]/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return { error: "Price should be a dollar amount, like 25 or 25.50." };
    value = Math.round(Number(s) * 100);
  } else if (mode) {
    return { error: "Unknown price change." };
  }

  const changes = [];
  const skipped = [];
  for (const listing of listings ?? []) {
    const change = { id: listing.id };
    if (mode) {
      let next = null;
      if (mode === "percent") {
        const base = listing.regular_price_cents ?? listing.price_cents;
        if (base == null) { skipped.push({ id: listing.id, reason: "no price yet" }); continue; }
        next = Math.round((base * (100 + value)) / 100);
      } else if (mode === "guide") {
        const guide = Number(listing.guide);
        if (!(guide > 0)) { skipped.push({ id: listing.id, reason: "no guide value" }); continue; }
        next = Math.round(guide * value);
      } else {
        next = value;
      }
      next = Math.min(SALE_LIMITS.maxPriceCents, Math.max(SALE_LIMITS.minPriceCents, next));
      const current = listing.regular_price_cents ?? listing.price_cents;
      if (next !== current) change.price_cents = next;
    }
    if (shippingCents != null && shippingCents !== listing.shipping_cents) change.shipping_cents = shippingCents;
    // A newly priced listing needs shipping too (src/lib/listingEdit.js).
    if (change.price_cents != null && listing.price_cents == null && listing.shipping_cents == null && change.shipping_cents == null) {
      skipped.push({ id: listing.id, reason: "needs a shipping price" });
      continue;
    }
    if (Object.keys(change).length > 1) changes.push(change);
  }
  return { changes, skipped };
}

// Buyer-side line under a marked-down price: "Black Friday sale, ends Dec 1".
export function saleTagLine(listing) {
  if (!listing?.regularPrice) return null;
  const ends = listing.saleEndsAt ? `ends ${shortDate(listing.saleEndsAt)}` : "";
  return [listing.saleName || "On sale", ends].filter(Boolean).join(", ");
}
