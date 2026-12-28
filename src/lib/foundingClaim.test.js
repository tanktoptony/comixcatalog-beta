import test from "node:test";
import assert from "node:assert/strict";
import { buildFoundingReminderEmail, emailProvenAtSignup, foundingReminderDue, signupReminderDue, hashFoundingToken, isFoundingTokenExpired, mapFoundingClaim } from "./foundingClaim.js";

test("token hashes are deterministic SHA-256 values without the raw token", () => {
  const hash = hashFoundingToken("secret-token");
  assert.equal(hash, "930bbdc51b6aed5c2a5678fd6e28dee7a05e8a4b643cfc0b4427c3efb86c0d94");
  assert.equal(hash.includes("secret-token"), false);
});

test("tokens expire at seven days", () => {
  const now = Date.parse("2026-10-13T12:00:00Z");
  assert.equal(isFoundingTokenExpired("2026-10-06T12:00:01Z", now), false);
  assert.equal(isFoundingTokenExpired("2026-10-06T12:00:00Z", now), true);
});

test("maps the RPC row to the public claim response", () => {
  assert.deepEqual(mapFoundingClaim([{ claimed: true, pass_number: 32, remaining: 68, already: false }]), { ok: true, number: 32, remaining: 68, already: false });
});

test("a claim is reminded once, a day after its only email, while its link is live", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const row = (createdAt, extra = {}) => ({ created_at: createdAt, sent_count: 1, confirmed_at: null, ...extra });
  assert.equal(foundingReminderDue(row("2026-12-07T12:00:01Z"), now), false, "under a day");
  assert.equal(foundingReminderDue(row("2026-12-07T12:00:00Z"), now), true, "exactly a day");
  assert.equal(foundingReminderDue(row("2026-12-01T12:00:01Z"), now), true, "still inside seven days");
  assert.equal(foundingReminderDue(row("2026-12-01T12:00:00Z"), now), false, "link already expired");
  assert.equal(foundingReminderDue(row("2026-12-05T12:00:00Z", { sent_count: 2 }), now), false, "resent or already reminded");
  assert.equal(foundingReminderDue(row("2026-12-05T12:00:00Z", { confirmed_at: "2026-12-05T12:05:00Z" }), now), false, "confirmed");
  assert.equal(foundingReminderDue(row("not a date"), now), false);
  assert.equal(foundingReminderDue(null, now), false);
});

test("the reminder carries the fresh link, no pass count and no em dash", () => {
  const url = "https://www.comixcatalog.com/api/founding/confirm?token=abc";
  const mail = buildFoundingReminderEmail("someone@example.com", url);
  assert.equal(mail.to, "someone@example.com");
  assert.ok(mail.text.includes(url) && mail.html.includes(url));
  assert.ok(mail.text.startsWith("Hey,\n\n"));
  const dashes = new RegExp(`[${String.fromCharCode(0x2014)}${String.fromCharCode(0x2013)}]`);
  for (const part of [mail.subject, mail.text, mail.html]) {
    assert.equal(dashes.test(part), false);
    assert.equal(/\b\d+ (?:left|remaining)\b|\bof 100\b/i.test(part), false);
  }
});

test("a clicked sign-up confirmation proves the inbox; an auto-confirmed account does not", () => {
  assert.equal(emailProvenAtSignup({ confirmation_sent_at: "2026-12-29T10:00:00Z", email_confirmed_at: "2026-12-29T10:04:00Z" }), true);
  // Auto-confirmed (Oct to Dec 2026): no confirmation was ever sent.
  assert.equal(emailProvenAtSignup({ email_confirmed_at: "2026-12-25T20:57:01Z" }), false);
  assert.equal(emailProvenAtSignup({ confirmation_sent_at: null, email_confirmed_at: "2026-12-25T20:57:01Z" }), false);
  // Sent but never clicked.
  assert.equal(emailProvenAtSignup({ confirmation_sent_at: "2026-12-29T10:00:00Z", email_confirmed_at: null }), false);
  assert.equal(emailProvenAtSignup(null), false);
});

test("an unclicked sign-up gets one fresh confirmation a day later, inside its first week", () => {
  const now = Date.parse("2026-12-30T12:00:00Z");
  const base = { email: "a@b.co", app_metadata: { provider: "email" }, created_at: "2026-12-29T11:00:00Z", confirmation_sent_at: "2026-12-29T11:00:00Z", email_confirmed_at: null };
  assert.equal(signupReminderDue(base, now), true);
  assert.equal(signupReminderDue({ ...base, confirmation_sent_at: "2026-12-30T01:00:00Z" }, now), false, "under a day since the last email");
  assert.equal(signupReminderDue({ ...base, email_confirmed_at: "2026-12-29T12:00:00Z" }, now), false, "already confirmed");
  assert.equal(signupReminderDue({ ...base, app_metadata: { provider: "email", confirm_reminded_at: "2026-12-30T11:00:00Z" } }, now), false, "already reminded");
  assert.equal(signupReminderDue({ ...base, created_at: "2026-12-20T11:00:00Z", confirmation_sent_at: "2026-12-20T11:00:00Z" }, now), false, "over a week old");
  assert.equal(signupReminderDue({ ...base, app_metadata: { provider: "google" } }, now), false);
});
