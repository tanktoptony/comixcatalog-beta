import { FEE_CONFIG, SHIP_RULES } from "./orders.js";

export const TRACKING_CARRIERS = Object.freeze(["usps", "ups", "fedex", "dhl", "other"]);

const TRACKING_PATTERN = /^[A-Za-z0-9 -]{8,40}$/;

export function validateTracking({ carrier, tracking_number: trackingNumber, ship_insured: shipInsured, ship_signature: shipSignature }, totalCents) {
  const normalizedCarrier = typeof carrier === "string" ? carrier.trim().toLowerCase() : "";
  const normalizedNumber = typeof trackingNumber === "string" ? trackingNumber.trim() : "";
  const required = totalCents >= FEE_CONFIG.tracking_required_cents;

  if (!TRACKING_CARRIERS.includes(normalizedCarrier)) {
    return { ok: false, error: "Choose a shipping carrier." };
  }
  if (required && !normalizedNumber) {
    return { ok: false, error: "Tracking is required for orders of $50 or more." };
  }
  if (totalCents >= SHIP_RULES.insurance_required_cents && shipInsured !== true) {
    return { ok: false, error: "Orders of $250 or more must ship insured for the full amount." };
  }
  if (totalCents >= SHIP_RULES.signature_required_cents && shipSignature !== true) {
    return { ok: false, error: "Orders of $750 or more must ship with signature on delivery." };
  }
  if (normalizedNumber && !TRACKING_PATTERN.test(normalizedNumber)) {
    return { ok: false, error: "Tracking must be 8 to 40 letters, numbers, spaces, or hyphens." };
  }
  return {
    ok: true,
    carrier: normalizedCarrier,
    trackingNumber: normalizedNumber || null,
    shipInsured: shipInsured === true ? true : null,
    shipSignature: shipSignature === true ? true : null,
  };
}

export function trackingUrl(carrier, number) {
  if (!number) return null;
  const value = encodeURIComponent(number.replaceAll(" ", ""));
  const urls = {
    usps: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${value}`,
    ups: `https://www.ups.com/track?tracknum=${value}`,
    fedex: `https://www.fedex.com/fedextrack/?trknbr=${value}`,
    dhl: `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${value}`,
  };
  return urls[carrier] || null;
}
