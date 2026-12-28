// One reminder for an unconfirmed Founding Collector claim.
//
// A member who signs up with email asks for a pass and gets one confirmation
// email (src/app/api/founding/status/route.js). Of the first 38 such claims,
// 31 were confirmed, every one within 3 hours, and none later, so the other 7
// most likely never saw the email. This sends each unconfirmed claim one
// reminder, 24 hours after its only email, with a fresh link
// (foundingReminderDue() in src/lib/foundingClaim.js). The fresh token replaces
// the old one and restarts the seven-day window; sent_count goes to 2, so the
// same claim is never reminded twice.
//
// It is an account email about a pass the member asked for, so it is outside
// the two-a-week cap (src/lib/emailCap.js) like the first confirmation.
//
// Dry run by default (prints who would get one). --apply sends.
// Runs hourly in founding-reminders.yml.

import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { buildFoundingReminderEmail, createFoundingToken, foundingReminderDue, hashFoundingToken, signupReminderDue } from "../src/lib/foundingClaim.js";
import { foundingInboxIsClaimed } from "../src/lib/foundingInbox.js";
import { resendBatch, SITE_URL } from "../src/lib/newsletter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env.local") });

const CAP = 100;
const apply = process.argv.includes("--apply");

for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
  if (!process.env[name]) throw new Error(`${name} is required`);
}
if (apply && !process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is required with --apply");

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

// Unclicked sign-up confirmations (Dec 28, 2026). Since email confirmation
// went on, a member who never clicks the sign-up email can't sign in at all,
// and Supabase never sends a second one. Each gets one fresh confirmation a
// day later, inside the account's first week (signupReminderDue()), marked
// with app_metadata.confirm_reminded_at so it goes once. Runs whether or not
// passes remain: it is about getting into the account.
{
  const users = [];
  for (let page = 1; page <= 20; page += 1) {
    const { data, error: listError } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (listError) throw new Error(`user list failed: ${listError.message}`);
    users.push(...(data?.users ?? []));
    if ((data?.users?.length ?? 0) < 1000) break;
  }
  const dueSignups = users.filter((user) => signupReminderDue(user, Date.now()));
  console.log(`${users.length} accounts, ${dueSignups.length} unconfirmed sign-up(s) due a fresh confirmation.`);
  for (const user of dueSignups) {
    if (!apply) { console.log(`would resend confirmation to account ${user.id} (signed up ${user.created_at})`); continue; }
    const stamp = new Date().toISOString();
    const { error: markError } = await db.auth.admin.updateUserById(user.id, { app_metadata: { ...user.app_metadata, confirm_reminded_at: stamp } });
    if (markError) throw new Error(`reminder mark failed for ${user.id}: ${markError.message}`);
    const { error: resendError } = await db.auth.resend({ type: "signup", email: user.email, options: { emailRedirectTo: `${SITE_URL}/auth/callback` } });
    if (resendError) {
      const { error: undoError } = await db.auth.admin.updateUserById(user.id, { app_metadata: { ...user.app_metadata, confirm_reminded_at: null } });
      if (undoError) console.error(`undo failed for ${user.id}: ${undoError.message}`);
      console.error(`confirmation resend failed for ${user.id}: ${resendError.message}`);
      process.exitCode = 1;
      continue;
    }
    console.log(`resent confirmation to account ${user.id}`);
  }
}

const { count: claimed, error: countError } = await db.from("profiles")
  .select("id", { count: "exact", head: true }).eq("is_founding_collector", true);
if (countError) throw new Error(`founder count failed: ${countError.message}`);
if ((claimed ?? 0) >= CAP) {
  console.log("All founding passes are claimed. Nothing to remind.");
  process.exit(0);
}

// Only unconfirmed claims with a single email can be due; one page is plenty
// while passes are capped at 100.
const { data: rows, error } = await db.from("founding_claim_tokens")
  .select("user_id, email, created_at, sent_count, confirmed_at")
  .is("confirmed_at", null).eq("sent_count", 1).order("created_at").range(0, 999);
if (error) throw new Error(`claim read failed: ${error.message}`);

const now = Date.now();
const due = (rows ?? []).filter((row) => foundingReminderDue(row, now));
console.log(`${rows?.length ?? 0} unconfirmed single-email claims, ${due.length} due a reminder.`);

let sent = 0;
for (const row of due) {
  const { data: profile, error: profileError } = await db.from("profiles")
    .select("username, is_founding_collector").eq("id", row.user_id).maybeSingle();
  if (profileError) throw new Error(`profile read failed: ${profileError.message}`);
  const who = profile?.username ?? row.user_id;
  if (!profile) { console.log(`skip ${who}: no profile`); continue; }
  if (profile.is_founding_collector) { console.log(`skip ${who}: already a founder`); continue; }
  if (await foundingInboxIsClaimed(db, row.user_id)) { console.log(`skip ${who}: this inbox already holds a pass`); continue; }
  if (!apply) { console.log(`would remind ${who} (claimed ${row.created_at})`); continue; }

  const token = createFoundingToken();
  const stamp = new Date().toISOString();
  // Claim the row first: only a row still at one email and unconfirmed moves,
  // so an overlapping run or a resend the member just pressed can't double up.
  const { data: moved, error: claimError } = await db.from("founding_claim_tokens")
    .update({ token_hash: hashFoundingToken(token), created_at: stamp, last_sent_at: stamp, sent_count: 2 })
    .eq("user_id", row.user_id).eq("sent_count", 1).is("confirmed_at", null).select("user_id");
  if (claimError) throw new Error(`claim update failed for ${who}: ${claimError.message}`);
  if (!moved?.length) { console.log(`skip ${who}: changed since read`); continue; }

  const url = `${SITE_URL}/api/founding/confirm?token=${encodeURIComponent(token)}`;
  try {
    await resendBatch([buildFoundingReminderEmail(row.email, url)]);
    sent += 1;
    console.log(`reminded ${who}`);
  } catch (sendError) {
    // Put the row back so the next run tries again. The old link stays dead,
    // which is fine: the member gets a new one then.
    const { error: undoError } = await db.from("founding_claim_tokens")
      .update({ sent_count: 1, created_at: row.created_at })
      .eq("user_id", row.user_id);
    if (undoError) console.error(`undo failed for ${who}: ${undoError.message}`);
    console.error(`send failed for ${who}: ${sendError?.message ?? sendError}`);
    process.exitCode = 1;
  }
}
console.log(apply ? `Sent ${sent} reminder(s).` : "Dry run: nothing sent.");
