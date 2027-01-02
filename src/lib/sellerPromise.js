export const SELLER_PROMISE = Object.freeze({
  version: "1",
  date: "2026-12-23",
  title: "The Seller Promise",
  intro: "Before a book of mine gets a Buy now button, I promise to:",
  points: [
    ["Grade it honestly.", "I pick the grade a careful collector would give it, I go through the defect checklist and mark every flaw I find, and I say if it's restored or signed."],
    ["Show the real copy.", "My photos are of the exact book the buyer will get, never a stock cover or another copy."],
    ["Ship on time and pack it right.", "I ship within 3 business days, with tracking on orders of $50 or more, insured for the full amount at $250 or more, and with signature on delivery at $750 or more, packed so it arrives in the condition I described."],
    ["Make it right.", "If a book arrives not as described, I send the buyer a prepaid return label and they get a full refund once it's back."],
    ["Keep the sale on ComixCatalog.", "I never ask a buyer to pay me outside checkout."],
  ],
  footer: "ComixCatalog can pause checkout for a seller who breaks this promise.",
});

export const GRADING_GUIDE = [
  ["Mint", "9.9 to 10.0", "Flawless. Almost never seen outside a slab."],
  ["Near Mint", "9.2 to 9.8", "Nearly perfect: flat, glossy, sharp corners. Any flaw is tiny and takes a close look to find."],
  ["Very Fine", "7.5 to 9.0", "Light wear: a small spine stress or two, slight corner wear, still glossy and flat."],
  ["Fine", "5.5 to 7.0", "Clearly handled: spine stress, small creases, some loss of gloss."],
  ["Very Good", "3.5 to 5.0", "Read and worn: stressed or rolled spine, creases, small tears, minor soiling."],
  ["Good", "1.8 to 3.0", "Heavily read but complete: big creases, tears, soiling or a loose cover."],
  ["Fair", "1.0 to 1.5", "Very worn: heavy creases and soiling, small pieces may be missing."],
  ["Poor", "0.5", "Badly damaged: big pieces missing, heavy stains, may be incomplete."],
];
export const GRADING_TIP = "Between two grades? Pick the lower one and say why in the notes.";

export const DEFECTS = [
  ["spine_stress", "Spine stress or a rolled spine"], ["creases", "Creases that break the color"], ["corner_wear", "Worn, rounded or bent corners"],
  ["tears", "Tears, chips or missing pieces"], ["stains", "Stains, water damage or foxing"], ["writing", "Writing, stamps, stickers or price tags"],
  ["staples", "Loose, rusty or replaced staples"], ["detached", "Loose or detached cover or centerfold"], ["cut_out", "Coupon, page or Marvel Value Stamp cut out"],
  ["fading", "Sun fade or dust shadow"], ["pages", "Tanned or brittle pages"], ["odor", "Smoke or musty smell"],
];

export const PHOTO_RULE = Object.freeze({ listedBefore: "2026-12-24T06:00:00Z", graceUntil: "2027-01-07T06:00:00Z", closeupsFromCents: 10000, closeupsNeeded: 2 });

const DEFECT_IDS = new Set(DEFECTS.map(([id]) => id));
export function requiredPhotoKinds({ slabbed, priceCents }) {
  const kinds = slabbed ? ["front", "back", "slab_label"] : ["front", "back", "spine", "interior"];
  if (!slabbed && Number(priceCents) >= PHOTO_RULE.closeupsFromCents) kinds.push(...Array(PHOTO_RULE.closeupsNeeded).fill("closeup"));
  return kinds;
}
export function photoGaps(photos, options) {
  const seen = new Map();
  for (const photo of photos ?? []) {
    if (photo?.moderation && photo.moderation !== "ok") continue;
    const kind = photo?.kind === "defect" ? "closeup" : photo?.kind;
    seen.set(kind, (seen.get(kind) ?? 0) + 1);
  }
  return requiredPhotoKinds(options).filter((kind) => {
    const count = seen.get(kind) ?? 0;
    if (kind === "closeup") { seen.set(kind, count - 1); return count < 1; }
    return count < 1;
  });
}
export function inPhotoGrace(listingCreatedAt, now = new Date()) {
  return new Date(listingCreatedAt) < new Date(PHOTO_RULE.listedBefore) && new Date(now) < new Date(PHOTO_RULE.graceUntil);
}
export function validateDefects(value) {
  if (value === null) return { defects: null };
  if (!Array.isArray(value)) return { error: "Defects must be a list." };
  const defects = [...new Set(value.map(String))];
  if (defects.some((id) => !DEFECT_IDS.has(id))) return { error: "That defect is not recognized." };
  return { defects };
}
