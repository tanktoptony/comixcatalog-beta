"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "@/lib/apiClient";
import { shippingError, toCents, validateListingEdit, LIMITS, RAW_CONDITIONS } from "@/lib/listingEdit";
import { DEFECTS, GRADING_GUIDE, GRADING_TIP, requiredPhotoKinds } from "@/lib/sellerPromise";
import SellerPromiseAgree from "@/components/SellerPromiseAgree";
import PhotoManager from "@/components/PhotoManager";
import { KIND_LABELS } from "@/lib/listingPhotos";
import { trackEvent } from "@/lib/analytics";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { computeOrderAmounts, platformFeeBpsFor } from "@/lib/orders";

// Seller's listing editor (opened from the library): price, shipping,
// offers, condition (raw copies; a slab already has its grade), condition
// notes, restored/signed. Saves through
// PATCH /api/listings/:id; the same rules run here first so mistakes show
// up before the round trip.

// "Spine, Interior, 2 close-ups" from the server's list of missing kinds.
function missingPhotosLabel(gaps) {
  const closeups = gaps.filter((kind) => kind === "closeup").length;
  const named = [...new Set(gaps.filter((kind) => kind !== "closeup"))].map((kind) => KIND_LABELS[kind] ?? kind);
  if (closeups) named.push(closeups === 1 ? "1 close-up" : `${closeups} close-ups`);
  return named.join(", ");
}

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
  const [defects, setDefects] = useState(Array.isArray(listing.defects) ? listing.defects : []);
  const [defectsConfirmed, setDefectsConfirmed] = useState(listing.defects != null);
  // Send the checklist only when it was loaded or touched, so a listing read
  // before migration 0129 can't save over a checklist it never saw.
  const [defectsTouched, setDefectsTouched] = useState(false);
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
  const slabbed = Boolean(String(listing.slab_company ?? "").trim());

  const loadCheckout = useCallback(() => {
    authedFetch(`/api/listings/${listing.id}/checkout-eligibility`).then(async (response) => {
      if (response.status === 404) return;
      const body = await response.json().catch(() => ({}));
      if (response.ok) setCheckout(body);
    }).catch(() => {});
  }, [listing.id]);

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    loadCheckout();
  }, [loadCheckout]);

  async function save(e) {
    e.preventDefault();
    const body = { price, shipping, acceptsOffers, conditionNotes: notes, restored, signed, ...(graded ? {} : { condition }), ...(!slabbed && ("defects" in listing || defectsTouched) ? { defects: defectsConfirmed ? defects : null } : {}) };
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

        {priceCents != null && checkout?.checklist && <section className="le-checklist"><h3>Buy now checklist</h3><p>Seller Promise: {checkout.checklist.promiseAccepted ? "agreed" : "not yet"}</p>{!checkout.checklist.promiseAccepted && <SellerPromiseAgree compact onAccepted={loadCheckout} />}<p>Condition: {graded || condition ? "set" : "still needed"}</p><p>Shipping: {shippingCents != null ? "set" : "still needed"}</p><p>Photos: {checkout.checklist.photoGaps?.length ? `Still needed: ${missingPhotosLabel(checkout.checklist.photoGaps)}` : "All photos in"}</p>{!slabbed && <p>Defect checklist: {checkout.checklist.defectsReviewed ? "reviewed" : "not yet"}</p>}{checkout.checklist.graceUntil && checkout.checklist.photoGaps?.length > 0 && <p>Buy now stays on for this book until January 6. After that it needs everything above.</p>}</section>}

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
        {!graded && (
          <details className="le-guide">
            <summary>Grading guide</summary>
            <dl>{GRADING_GUIDE.map(([grade, range, description]) => <div key={grade}><dt>{grade} <span>{range}</span></dt><dd>{description}</dd></div>)}</dl>
            <p>{GRADING_TIP}</p>
          </details>
        )}

        {!slabbed && <fieldset className="le-defects"><legend>Defect checklist</legend><p>Mark every flaw you find. Buyers see what you marked.</p><div className="le-defect-grid">{DEFECTS.map(([id, label]) => <label className="le-check" key={id}><input type="checkbox" checked={defects.includes(id)} onChange={(e) => { setDefectsTouched(true); setDefects((current) => e.target.checked ? [...current, id] : current.filter((value) => value !== id)); }} /><span>{label}</span></label>)}</div><label className="le-check le-defects-confirm"><input type="checkbox" checked={defectsConfirmed} onChange={(e) => { setDefectsTouched(true); setDefectsConfirmed(e.target.checked); }} /><span>I checked this copy for everything above</span></label></fieldset>}

        <label className="le-check">
          <input type="checkbox" checked={acceptsOffers} onChange={(e) => setAcceptsOffers(e.target.checked)} />
          <span>Accept offers</span>
        </label>

        <label className="le-field">
          <span>Condition notes</span>
          <textarea rows={4} maxLength={LIMITS.maxNotes} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Spine stress, color breaks, corner wear, Marvel value stamp intact…" />
        </label>

        {listing.collection_id && <PhotoManager collectionId={listing.collection_id} requiredKinds={requiredPhotoKinds({ slabbed, priceCents })} onPhotoAdded={() => onPhotoAdded?.(listing.collection_id)} onChange={loadCheckout} />}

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
