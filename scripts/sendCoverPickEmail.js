// Emails each member who has books waiting on /covers/pick: how many of
// their books still need a cover, up to five titles, and the link. Manual
// only (cover-pick-email.yml), dry run unless --apply. Members with
// email_tips off are skipped, and email_campaign_sends (migration 0111) keeps
// anyone from getting the same campaign twice.
//
// Usage:
//   node scripts/sendCoverPickEmail.js [--only=user1,user2] [--campaign=cover-picks-2026-11] [--out=dir] [--apply]

import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { fetchAllPages } from "./lib/collectionValues.js";
import { buildCoverPickEmail, openPickBooks } from "../src/lib/coverPicks.js";
import { signTipsUnsubscribeToken } from "../src/lib/activationNudges.js";
import { resendBatch } from "../src/lib/newsletter.js";
import { issueNumberSuffix } from "../src/lib/issueNumberLabel.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env.local"), quiet: true });

const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const apply = process.argv.includes("--apply");
const only = new Set((option("only") || "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean));
const campaign = option("campaign") || "cover-picks-2026-11";
const outDir = option("out");
if (!/^[a-z0-9-]{3,64}$/.test(campaign)) throw new Error("--campaign must be 3-64 lowercase letters, digits or dashes");
for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "EMAIL_UNSUBSCRIBE_SECRET"]) {
  if (!process.env[name]) throw new Error(`${name} is required`);
}
if (apply && !process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is required with --apply");

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const excluded = new Set(["test_tony", "test_tony_depaul", "thrice347", "tanktop__"]);
const OWNED = ["owned", "for_sale"];
const CHUNK = 200;

async function inChunks(ids, load) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await load(ids.slice(i, i + CHUNK))));
  return out;
}

const candidates = await fetchAllPages(() => supabase.from("cover_candidates").select("id, gcd_issue_id, is_variant, sort_order"), "id");
const candidateIssueIds = [...new Set(candidates.map((c) => Number(c.gcd_issue_id)))];
const covered = await inChunks(candidateIssueIds, (chunk) => fetchAllPages(
  () => supabase.from("canonical_covers").select("id, gcd_issue_id").in("gcd_issue_id", chunk).not("storage_path", "is", null), "id"));
const owners = await inChunks(candidateIssueIds, (chunk) => fetchAllPages(
  () => supabase.from("user_collections").select("id, user_id, gcd_issue_id").in("gcd_issue_id", chunk).in("status", OWNED), "id"));
const picks = await fetchAllPages(() => supabase.from("cover_picks").select("id, user_id, gcd_issue_id"), "id");
const profiles = await fetchAllPages(() => supabase.from("profiles").select("id, username, email_tips").eq("email_tips", true), "id");

let sent = new Set();
try {
  sent = new Set((await fetchAllPages(() => supabase.from("email_campaign_sends").select("user_id").eq("campaign", campaign), "user_id")).map((r) => String(r.user_id)));
} catch (error) {
  if (apply) throw error;
}

const ownedByUser = new Map();
for (const row of owners) {
  if (!ownedByUser.has(row.user_id)) ownedByUser.set(row.user_id, []);
  ownedByUser.get(row.user_id).push(row.gcd_issue_id);
}
const pickedByUser = new Map();
for (const row of picks) {
  if (!pickedByUser.has(row.user_id)) pickedByUser.set(row.user_id, []);
  pickedByUser.get(row.user_id).push(row.gcd_issue_id);
}

const recipients = profiles
  .filter((p) => {
    const name = String(p.username || "").toLowerCase();
    if (only.size) return only.has(name);
    return name && !excluded.has(name);
  })
  .filter((p) => !sent.has(String(p.id)))
  .map((p) => ({ profile: p, books: openPickBooks({ ownedIssueIds: ownedByUser.get(p.id) || [], candidates, coveredIssueIds: covered.map((c) => c.gcd_issue_id), pickedIssueIds: pickedByUser.get(p.id) || [] }) }))
  .filter((r) => r.books.length > 0);

const issueIds = [...new Set(recipients.flatMap((r) => r.books.slice(0, 5).map((b) => b.gcdIssueId)))];
const issues = await inChunks(issueIds, async (chunk) => {
  const { data, error } = await supabase.from("gcd_issues").select("gcd_id, issue_number, series_gcd_id").in("gcd_id", chunk);
  if (error) throw error;
  return data ?? [];
});
const seriesIds = [...new Set(issues.map((i) => i.series_gcd_id).filter(Boolean))];
const series = await inChunks(seriesIds, async (chunk) => {
  const { data, error } = await supabase.from("series").select("gcd_id, title, year_start_cached").in("gcd_id", chunk);
  if (error) throw error;
  return data ?? [];
});
const issueById = new Map(issues.map((i) => [Number(i.gcd_id), i]));
const seriesById = new Map(series.map((s) => [Number(s.gcd_id), s]));
const titleFor = (id) => {
  const issue = issueById.get(Number(id));
  const s = issue ? seriesById.get(Number(issue.series_gcd_id)) : null;
  return `${s?.title || "Unknown series"}${s?.year_start_cached ? ` (${s.year_start_cached})` : ""}${issueNumberSuffix(issue?.issue_number)}`;
};

if (!apply && outDir) await mkdir(outDir, { recursive: true });
const summary = [];
for (const { profile, books } of recipients) {
  const { data, error } = await supabase.auth.admin.getUserById(profile.id);
  if (error) throw new Error(`Email lookup failed for ${profile.id}: ${error.message}`);
  const email = data?.user?.email;
  if (!email) continue;
  const unsubscribeUrl = `https://www.comixcatalog.com/unsubscribe/tips?token=${encodeURIComponent(signTipsUnsubscribeToken(profile.id))}`;
  const message = buildCoverPickEmail({ email, username: profile.username, books: books.map((b) => ({ title: titleFor(b.gcdIssueId) })), unsubscribeUrl, campaign });
  if (apply) {
    const { data: claimed, error: claimError } = await supabase.from("email_campaign_sends")
      .upsert({ user_id: profile.id, campaign }, { onConflict: "user_id,campaign", ignoreDuplicates: true }).select("user_id");
    if (claimError) throw claimError;
    if (!claimed?.length) continue;
    try {
      await resendBatch([message]);
    } catch (sendError) {
      await supabase.from("email_campaign_sends").delete().eq("user_id", profile.id).eq("campaign", campaign);
      throw sendError;
    }
    console.log(`Sent cover pick email to @${profile.username}`);
  } else if (outDir) {
    const file = String(profile.username || profile.id).replace(/[^a-z0-9._-]/gi, "_");
    await writeFile(path.join(outDir, `${file}.html`), message.html, "utf8");
    await writeFile(path.join(outDir, `${file}.txt`), message.text, "utf8");
  }
  summary.push({ username: profile.username, books: books.length, first: titleFor(books[0].gcdIssueId) });
}
console.table(summary);
console.log(`${apply ? "Sent" : "Dry run prepared"} ${summary.length} cover pick email${summary.length === 1 ? "" : "s"}.`);
