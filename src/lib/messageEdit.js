// Editing a message you sent (Dec 17, 2026). A member who talks to text
// sent three messages in a row just to fix typos ("I said I were looking I
// meant I was looking"). The sender can now fix one for a short while,
// the same 15 minutes comments allow (src/lib/comments.js), and it shows
// "edited". Order threads stay as sent: what a buyer and seller agreed to
// is part of the order's record.

export const MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;
export const MESSAGE_MAX_LENGTH = 4000;

// Whether `userId` may still edit message `m`.
export function canEditMessage(m, userId, now = Date.now()) {
  if (!m || !userId || m.sender_id !== userId) return false;
  if (m.is_system || m.order_id) return false;
  const sent = Date.parse(m.created_at);
  if (!Number.isFinite(sent)) return false;
  return now - sent <= MESSAGE_EDIT_WINDOW_MS && now >= sent - 60 * 1000;
}

// Minutes left to edit, rounded up, for "Edit (12 min left)". 0 = closed.
export function editMinutesLeft(m, now = Date.now()) {
  const sent = Date.parse(m?.created_at);
  if (!Number.isFinite(sent)) return 0;
  const left = sent + MESSAGE_EDIT_WINDOW_MS - now;
  return left > 0 ? Math.ceil(left / 60000) : 0;
}

// The new body to save, or { error }.
export function editedBody(value, previous) {
  const body = typeof value === "string" ? value.trim() : "";
  if (!body) return { error: "Message can't be empty." };
  if (body.length > MESSAGE_MAX_LENGTH) return { error: "Message is too long." };
  if (typeof previous === "string" && body === previous.trim()) return { error: "Nothing changed." };
  return { body };
}
