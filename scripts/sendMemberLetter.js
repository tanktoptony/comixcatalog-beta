// Send a Markdown letter to ComixCatalog members. Dry run unless --apply.
//
//   node scripts/sendMemberLetter.js content/letters/2026-12-founders-roadmap.md
//   node scripts/sendMemberLetter.js content/letters/2026-12-founders-roadmap.md --only=reader --apply
//
// Members are claimed in email_campaign_sends before each Resend batch, so a
// campaign can be safely retried. Use --no-claim only for an intentional test.

import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { fetchAllPages } from "./lib/collectionValues.js";
import {
  buildMemberLetter,
  claimCampaignSend,
  fillMemberLetter,
  parseMemberLetter,
  releaseCampaignSend,
  selectMemberLetterRecipients,
  memberLetterUnsubscribeUrl,
} from "../src/lib/memberLetter.js";
import { renderNewsletter, resendBatch, wrapNewsletter } from "../src/lib/newsletter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env.local"), quiet: true });

function option(name) {
  const prefix = `--${name}=`;
  const argument = process.argv.find((value) => value.startsWith(prefix));
  return argument ? argument.slice(prefix.length) : null;
}

const fileArgument = process.argv[2];
const apply = process.argv.includes("--apply");
const noClaim = process.argv.includes("--no-claim");
const only = option("only") || "";
const lettersDir = path.resolve(__dirname, "../content/letters");

if (!fileArgument) {
  console.error("usage: node scripts/sendMemberLetter.js <content/letters/letter.md> [--only=username] [--apply] [--no-claim]");
  process.exit(2);
}

const file = path.resolve(process.cwd(), fileArgument);
const relative = path.relative(lettersDir, file);
if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !file.endsWith(".md")) {
  throw new Error("letter file must be a Markdown file under content/letters/");
}

for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "EMAIL_UNSUBSCRIBE_SECRET"]) {
  if (!process.env[name]) throw new Error(`${name} is required`);
}
if (apply && !process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is required with --apply");

const issue = parseMemberLetter(fs.readFileSync(file, "utf8"));
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function sentIdsForCampaign() {
  if (noClaim) return new Set();
  try {
    const rows = await fetchAllPages(
      () => db.from("email_campaign_sends").select("user_id").eq("campaign", issue.campaign),
      "user_id"
    );
    return new Set(rows.map((row) => String(row.user_id)));
  } catch (error) {
    const missing = ["42P01", "PGRST205"].includes(error?.code);
    if (missing && !apply) {
      console.log("email_campaign_sends does not exist yet (migration 0111); previewing everyone.");
      return new Set();
    }
    throw error;
  }
}

const profiles = await fetchAllPages(
  () => db.from("profiles").select("id, username, is_founding_collector, email_tips").not("username", "is", null),
  "id"
);
const candidates = selectMemberLetterRecipients(profiles, {
  audience: issue.audience,
  only,
  sentIds: await sentIdsForCampaign(),
});

const recipients = [];
for (const profile of candidates) {
  const { data, error } = await db.auth.admin.getUserById(profile.id);
  if (error) throw new Error(`Email lookup failed for ${profile.id}: ${error.message}`);
  const email = data?.user?.email;
  if (!email) continue;
  recipients.push({ profile, message: buildMemberLetter({ issue, email, userId: profile.id, username: profile.username }) });
}

console.log(`${apply ? "Sending" : "Dry run"}: "${issue.subject}" (${issue.campaign}, ${issue.audience})`);
console.log(`  recipients: ${recipients.length}${only ? " (only selected usernames)" : " eligible members"}`);

// The preview shows the first recipient's own invite link, if the letter uses one.
const rendered = renderNewsletter(fillMemberLetter(issue.body, { username: recipients[0]?.profile.username ?? "example" }));
const preview = wrapNewsletter({ ...issue, ...rendered }, memberLetterUnsubscribeUrl("preview"));
console.log("  rendered text:\n");
console.log(preview.text);

if (!apply) {
  console.log(`Re-run with --only=username --apply to send to one member, or --apply to send to all eligible ${issue.audience}.`);
  process.exit(0);
}

let sent = 0;
for (let i = 0; i < recipients.length; i += 100) {
  const batch = [];
  const claimedIds = [];
  for (const recipient of recipients.slice(i, i + 100)) {
    if (!noClaim && !(await claimCampaignSend(db, recipient.profile.id, issue.campaign))) continue;
    batch.push(recipient.message);
    claimedIds.push(recipient.profile.id);
  }
  if (!batch.length) continue;
  try {
    await resendBatch(batch);
    sent += batch.length;
    console.log(`  accepted by Resend: ${batch.length}`);
  } catch (error) {
    if (!noClaim) {
      for (const userId of claimedIds) await releaseCampaignSend(db, userId, issue.campaign);
    }
    throw error;
  }
}

console.log(`Sent ${sent} member letter${sent === 1 ? "" : "s"}.`);
