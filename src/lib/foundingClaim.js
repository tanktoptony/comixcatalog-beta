import { createHash, randomBytes } from "node:crypto";
import { REPLY_TO_EMAIL } from "./newsletter.js";

export const FOUNDING_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// A claim still unconfirmed a day after its only email gets one reminder
// with a fresh link (scripts/sendFoundingReminders.js). Of the first 38 email
// claims, 31 were confirmed, every one within 3 hours, and none later: the
// other 7 most likely never saw the email.
export const FOUNDING_REMINDER_AFTER_MS = 24 * 60 * 60 * 1000;

// True when the account itself was confirmed by clicking a sign-up email.
// Since Dec 28, 2026 Supabase sends that email at sign-up (mailer_autoconfirm
// off), so it already proves the inbox and the founding pass is granted on
// the spot, the way a Google sign-in is: one email, not two. Accounts that
// were auto-confirmed (Oct to Dec 2026) have no confirmation_sent_at, or a
// confirmation stamped the same instant as creation, and keep the founding
// email (four members were stuck exactly there, each with two unclicked).
export function emailProvenAtSignup(user) {
  const sent = Date.parse(user?.confirmation_sent_at ?? "");
  const confirmed = Date.parse(user?.email_confirmed_at ?? "");
  return Number.isFinite(sent) && Number.isFinite(confirmed) && confirmed >= sent;
}

// A sign-up whose confirmation email went unclicked can't sign in at all, so
// it gets one fresh confirmation email a day later (scripts/sendFoundingReminders.js),
// while the account is under seven days old. reminded = app_metadata stamp.
export function signupReminderDue(user, now = Date.now()) {
  if (!user || user.email_confirmed_at || !user.email) return false;
  if (user.app_metadata?.provider && user.app_metadata.provider !== "email") return false;
  if (user.app_metadata?.confirm_reminded_at) return false;
  const sent = Date.parse(user.confirmation_sent_at ?? "");
  const created = Date.parse(user.created_at ?? "");
  const current = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(sent) || !Number.isFinite(created) || !Number.isFinite(current)) return false;
  return current - sent >= FOUNDING_REMINDER_AFTER_MS && current - created < FOUNDING_TOKEN_TTL_MS;
}

export function createFoundingToken() {
  return randomBytes(32).toString("base64url");
}

export function hashFoundingToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

export function isFoundingTokenExpired(createdAt, now = Date.now()) {
  const created = new Date(createdAt).getTime();
  const current = now instanceof Date ? now.getTime() : Number(now);
  return !Number.isFinite(created) || !Number.isFinite(current) || current - created >= FOUNDING_TOKEN_TTL_MS;
}

export function mapFoundingClaim(data) {
  const row = Array.isArray(data) ? data[0] : data;
  return {
    ok: Boolean(row?.claimed),
    number: row?.pass_number != null && Number.isInteger(Number(row.pass_number)) ? Number(row.pass_number) : null,
    remaining: Math.max(0, Number(row?.remaining) || 0),
    already: Boolean(row?.already),
  };
}

export function buildFoundingClaimEmail(email, confirmUrl) {
  const lines = [
    "Thanks for signing up for ComixCatalog.",
    "Confirm your email and your Founding Collector pass is yours, as long as one of the 100 is still open. They go first come, first served.",
  ];
  const text = `Hey,\n\n${lines.join("\n\n")}\n\nConfirm your email: ${confirmUrl}\n\nIf you didn't sign up, ignore this and nothing happens.\n\nTony\nComixCatalog`;
  const p = (s) => `<p style="font-family:Arial,sans-serif;color:#222;line-height:1.5">${s}</p>`;
  const html = [
    p("Hey,"),
    ...lines.map(p),
    `<p><a href="${confirmUrl}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:4px;font-family:Arial,sans-serif">Confirm your email</a></p>`,
    p("If you didn't sign up, ignore this and nothing happens."),
    p("Tony<br>ComixCatalog"),
  ].join("");
  // hello@comixcatalog.com can't receive mail (the apex has no MX), and this is
  // signed by Tony, so a reply has to land somewhere he reads it.
  return { to: email, reply_to: REPLY_TO_EMAIL, subject: "Confirm your email to claim your Founding Collector pass", text, html };
}

// Only a claim with exactly one email sent: a member who pressed resend
// already has a second email, and the reminder itself makes it two, so
// nobody gets more than one. The original link must still be live (under
// seven days old), so nobody is reminded about a claim from weeks ago.
export function foundingReminderDue(row, now = Date.now()) {
  if (!row || row.confirmed_at) return false;
  if (Number(row.sent_count) !== 1) return false;
  const created = new Date(row.created_at).getTime();
  const current = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(created) || !Number.isFinite(current)) return false;
  const age = current - created;
  return age >= FOUNDING_REMINDER_AFTER_MS && age < FOUNDING_TOKEN_TTL_MS;
}

// Same words Tony's Dec 7 resend used for the seven stuck claims.
export function buildFoundingReminderEmail(email, confirmUrl) {
  const lines = [
    "You asked for a Founding Collector pass when you signed up for ComixCatalog, but the confirmation email looks like it got lost, maybe in spam. Here's a fresh link.",
    "One click and the pass is yours, as long as one of the 100 is still open.",
  ];
  const text = `Hey,\n\n${lines.join("\n\n")}\n\nClaim your pass: ${confirmUrl}\n\nTony\nComixCatalog`;
  const p = (s) => `<p style="font-family:Arial,sans-serif;color:#222;line-height:1.5">${s}</p>`;
  const html = [
    p("Hey,"),
    ...lines.map(p),
    `<p><a href="${confirmUrl}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:4px;font-family:Arial,sans-serif">Claim your pass</a></p>`,
    p("Tony<br>ComixCatalog"),
  ].join("");
  return { to: email, reply_to: REPLY_TO_EMAIL, subject: "Your Founding Collector pass is still waiting", text, html };
}
