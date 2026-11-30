"use client";

import { useEffect, useRef, useState } from "react";
import { authedFetch } from "@/lib/apiClient";
import { shippingError, toCents, validateListingEdit, LIMITS, RAW_CONDITIONS } from "@/lib/listingEdit";
import PhotoManager from "@/components/PhotoManager";
import { trackEvent } from "@/lib/analytics";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { computeOrderAmounts, platformFeeBpsFor } from "@/lib/orders";

// Seller's listing editor (opened from the library): price, shipping,
// offers, condition (raw copies; a slab already has its grade), condition
// notes, restored/signed. Saves through
// PATCH /api/listings/:id; the same rules run here first so mistakes show
// up before the round trip.

const dollars = (cents) => (cents == null ? "" : (cents / 100).toFixed(cents % 100 ? 2 : 0));

export default function ListingEditor({ listing, title, estValue, onClose, onSaved, onPhotoAdded }) {
  const { profile, profileLoading } = useAuth();
  const [price, setPrice] = useState(dollars(listing.price_cents));
  const [shipping, setShipping] = useState(dollars(listing.shipping_cents));
  const [acceptsOffers, setAcceptsOffers] = useState(listing.accepts_offers !== false);
  const [condition, setCondition] = useState(listing.condition ?? "");
  const graded = listing.grade_numeric != null;
  const [notes, setNotes] = useState(listing.condition_notes ?? "");
  const [restored, setRestored] = useState(Boolean(listing.restored));
  const [signed, setSigned] = useState(Boolean(listing.signed));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkout, setCheckout] = useState(null);
  const firstField = useRef(null);
  const priceCents = toCents(price);
  const shippingCents = toCents(shipping);
  const isFoundingCollector = Boolean(profile?.is_founding_collector);
  const preview = profile?.id && !profileLoading && priceCents != null && shippingCents != null
    && !Number.isNaN(priceCents) && !Number.isNaN(shippingCents)
    ? computeOrderAmounts({ priceCents, shippingCents, isFoundingCollector })
    : null;
  const platformFeePercent = platformFeeBpsFor({ isFoundingCollector }) / 100;

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (listing.price_cents == null) return;
    let active = true;
    authedFetch(`/api/listings/${listing.id}/checkout-eligibility`).then(async (response) => {
      if (response.status === 404) return;
      const body = await response.json().catch(() => ({}));
      if (active && response.ok) setCheckout(body);
    }).catch(() => {});
    return () => { active = false; };
  }, [listing.id, listing.price_cents]);

  async function save(e) {
    e.preventDefault();
    const body = { price, shipping, acceptsOffers, conditionNotes: notes, restored, signed, ...(graded ? {} : { condition }) };
    const check = validateListingEdit(body);
    if (check.error) return setError(check.error);
    const needsShipping = shippingError(check.patch, listing);
    if (needsShipping) return setError(needsShipping);
    setBusy(true);
    setError("");
    try {
      const res = await authedFetch(`/api/listings/${listing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't save your listing.");
      if (listing.price_cents == null && data.listing?.price_cents != null) trackEvent("listing_priced");
      onSaved?.(data.listing);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="le-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="le" onSubmit={save} role="dialog" aria-modal="true" aria-labelledby="le-title">
        <div className="le-head">
          <h2 id="le-title">Edit listing</h2>
          <p>{title}</p>
        </div>

        <div className="le-row">
          <label className="le-field">
            <span>Price</span>
            <div className="le-money">
              <em>$</em>
              <input ref={firstField} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={estValue ? String(Math.round(estValue)) : "Offers only"} />
            </div>
            <small>{estValue ? `Est. value $${Math.round(estValue).toLocaleString("en-US")}. Leave blank to take offers only.` : "Leave blank to take offers only."}</small>
            {checkout && <small>{checkout.message}{checkout.block === "seller_not_onboarded" && <> <Link href="/sell/payouts">Set up payouts</Link>.</>}</small>}
          </label>
          <label className="le-field">
            <span>Shipping</span>
            <div className="le-money">
              <em>$</em>
              <input inputMode="decimal" value={shipping} onChange={(e) => setShipping(e.target.value)} placeholder="5" aria-describedby="le-shipping-note" />
            </div>
            <small id="le-shipping-note" className={price && !shipping ? "le-need" : undefined}>
              {price && !shipping ? "Buyers need a shipping price. Enter 0 for free shipping." : "US shipping. 0 means free."}
            </small>
          </label>
        </div>

        {preview && (
          <p className="le-payout-preview">
            You&rsquo;ll get about ${(preview.sellerNet / 100).toFixed(2)} after the {platformFeePercent}% platform fee and estimated card processing.
          </p>
        )}

        {!graded && (
          <label className="le-field">
            <span>Condition</span>
            <select className="le-select" value={condition} onChange={(e) => setCondition(e.target.value)}>
              <option value="">Not set</option>
              {RAW_CONDITIONS.map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
            <small>Buyers see this next to the price. Buy now needs it.</small>
          </label>
        )}

        <label className="le-check">
          <input type="checkbox" checked={acceptsOffers} onChange={(e) => setAcceptsOffers(e.target.checked)} />
          <span>Accept offers</span>
        </label>

        <label className="le-field">
          <span>Condition notes</span>
          <textarea rows={4} maxLength={LIMITS.maxNotes} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Spine stress, color breaks, corner wear, Marvel value stamp intact…" />
        </label>

        {listing.collection_id && <PhotoManager collectionId={listing.collection_id} onPhotoAdded={() => onPhotoAdded?.(listing.collection_id)} />}

        <div className="le-checks">
          <label className="le-check">
            <input type="checkbox" checked={restored} onChange={(e) => setRestored(e.target.checked)} />
            <span>Restored (pressed or cleaned doesn&rsquo;t count; color touch, tape, trim do)</span>
          </label>
          <label className="le-check">
            <input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} />
            <span>Signed</span>
          </label>
        </div>

        {error && <p className="le-error" role="alert">{error}</p>}

        <div className="le-actions">
          <button type="button" className="le-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="le-save" disabled={busy}>
            {busy ? "Saving…" : "Save listing"}
          </button>
        </div>
      </form>
    </div>
  );
}
