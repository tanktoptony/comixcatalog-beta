// Boxes: a member's physical longboxes, mirrored in their library
// (migration 0127). Shared by the API routes, the library and the label
// page, so the rules live in one place.

import { hasSupporterPerks } from "./membership.js";

// Codes skip look-alike characters (0/O, 1/I/L) so one written on a box in
// marker can be typed back. 31^6 is about 887 million codes.
export const BOX_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const BOX_CODE_LENGTH = 6;
export const BOX_CODE_RE = /^[2-9A-HJKMNP-Z]{6}$/;

// Free members get a few boxes; founders, Collector+ and comped Pro get as
// many as they need. Everyone has a hard ceiling so one account can't fill
// the table.
export const FREE_BOX_LIMIT = 5;
export const MAX_BOXES = 500;
export const MAX_MOVE = 1000;

export const NAME_MAX = 80;
export const RANGE_MAX = 120;
export const PLACE_MAX = 80;

export function makeBoxCode(randomBytes) {
  const bytes = randomBytes(BOX_CODE_LENGTH * 2);
  let code = "";
  for (let i = 0; code.length < BOX_CODE_LENGTH && i < bytes.length; i += 1) {
    // 248 is the largest multiple of 31 under 256: rejecting above it keeps
    // every character equally likely.
    if (bytes[i] < 248) code += BOX_CODE_ALPHABET[bytes[i] % BOX_CODE_ALPHABET.length];
  }
  if (code.length < BOX_CODE_LENGTH) return makeBoxCode(randomBytes);
  return code;
}

// What someone typed or scanned, tidied: "7k3f-q2 " -> "7K3FQ2". Common
// misreads of the skipped characters map to the ones we use. Null if it
// can't be a code.
export function normalizeBoxCode(input) {
  if (typeof input !== "string") return null;
  const code = input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  return BOX_CODE_RE.test(code) ? code : null;
}

export function boxLimitFor(profile) {
  const unlimited = hasSupporterPerks({
    isPro: profile?.is_pro,
    isFounding: profile?.is_founding_collector,
    membershipTier: profile?.membership_tier,
  });
  return unlimited ? MAX_BOXES : FREE_BOX_LIMIT;
}

export function nextBoxNumber(numbers) {
  const used = new Set((numbers ?? []).map(Number));
  for (let n = 1; n <= 9999; n += 1) if (!used.has(n)) return n;
  return null;
}

function cleanText(value, max) {
  if (value == null) return null;
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? undefined : text;
}

// Validates a create or edit. `partial` allows leaving fields out (edit).
// Returns { value } or { error }.
export function validateBoxInput(body, { partial = false } = {}) {
  const input = body && typeof body === "object" ? body : {};
  const value = {};

  if (!partial || "name" in input) {
    const name = cleanText(input.name, NAME_MAX);
    if (!name) return { error: `Give the box a name, up to ${NAME_MAX} characters.` };
    value.name = name;
  }
  if (!partial || "range_note" in input) {
    const range = cleanText(input.range_note, RANGE_MAX);
    if (range === undefined) return { error: `Keep the range under ${RANGE_MAX} characters.` };
    value.range_note = range;
  }
  if (!partial || "place" in input) {
    const place = cleanText(input.place, PLACE_MAX);
    if (place === undefined) return { error: `Keep where it sits under ${PLACE_MAX} characters.` };
    value.place = place;
  }
  if (partial && !Object.keys(value).length) return { error: "Nothing to change." };
  return { value };
}

export function boxTitle(box) {
  if (!box) return "";
  return `Box ${box.number}: ${box.name}`;
}

export function boxPath(code) {
  return `/b/${code}`;
}

// Strangers who scan a label land here; tagged so label signups show up as
// their own source in the Monday email.
export const BOX_SIGNUP_PATH = "/founding-collectors?utm_source=box-label&utm_medium=print&utm_campaign=box-label";
