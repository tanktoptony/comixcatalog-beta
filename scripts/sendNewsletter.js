// Send one newsletter issue to every active subscriber via Resend.
//
//   node scripts/sendNewsletter.js content/newsletter/2026-10-first-issue.md              # dry run: renders, counts, sends nothing
//   node scripts/sendNewsletter.js content/newsletter/2026-10-first-issue.md --test=you@x  # sends ONLY to that address
//   node scripts/sendNewsletter.js content/newsletter/2026-10-first-issue.md --apply       # sends to the list
//
// Issue files: frontmatter (`subject`, `preheader`) then a Markdown body in
// the same subset the blog renders (headings, bold/italic, links, lists,
// standalone images). Rendered to simple HTML + a text alternative.
//
// Rules that are not optional:
// - Every recipient has unsubscribed_at IS NULL, checked at send time.
// - Every email carries a signed one-click unsubscribe link in the footer
//   and in List-Unsubscribe / List-Unsubscribe-Post headers (RFC 8058).
// - Sends are recorded in content/newsletter/.sent.json (committed by the
//   workflow) so the same issue cannot go out twice by accident.
// - RESEND_API_KEY / RESEND_FROM_EMAIL come from the environment only.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { parseNewsletter, renderNewsletter, resendBatch, unsubscribeUrl, wrapNewsletter } from "../src/lib/newsletter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env.local"), quiet: true });

const args = Object.fromEntries(process.argv.slice(3).filter((a) => a.startsWith("--")).map((a) => { const [k, v] = a.slice(2).split("="); return [k, v ?? true]; }));
const file = process.argv[2];
const APPLY = Boolean(args.apply);
const TEST_TO = typeof args.test === "string" ? args.test : null;
const SENT_LEDGER = path.resolve(__dirname, "../content/newsletter/.sent.json");
if (!file) { console.error("usage: node scripts/sendNewsletter.js <content/newsletter/issue.md> [--test=email] [--apply]"); process.exit(2); }

async function run() {
  const issue = parseNewsletter(fs.readFileSync(file, "utf8"));
  const slug = path.basename(file).replace(/\.md$/, "");
  const rendered = renderNewsletter(issue.body);
  const sent = fs.existsSync(SENT_LEDGER) ? JSON.parse(fs.readFileSync(SENT_LEDGER, "utf8")) : {};
  if (APPLY && sent[slug]) { console.error(`Refusing: ${slug} was already sent on ${sent[slug].at} to ${sent[slug].count} people. Remove it from content/newsletter/.sent.json if you really mean it.`); process.exit(1); }

  let recipients;
  if (TEST_TO) {
    recipients = [TEST_TO.trim().toLowerCase()];
  } else {
    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const rows = [];
    let last = 0;
    for (;;) {
      const { data, error } = await supabase.from("newsletter_subscribers").select("id, email").is("unsubscribed_at", null).gt("id", last).order("id").limit(1000);
      if (error) throw error;
      rows.push(...(data ?? []));
      if (!data || data.length < 1000) break;
      last = data[data.length - 1].id;
    }
    recipients = rows.map((r) => r.email);
  }

  console.log(`${APPLY || TEST_TO ? "Sending" : "Dry run"}: "${issue.subject}" (${slug})`);
  console.log(`  recipients: ${recipients.length}${TEST_TO ? " (test address only)" : " active subscribers"}`);
  console.log(`  body: ${issue.body.split(/\s+/).length} words`);
  if (!APPLY && !TEST_TO) {
    const sample = wrapNewsletter({ ...issue, ...rendered }, unsubscribeUrl("preview@example.com"));
    const out = path.resolve(__dirname, "../content/newsletter/.preview.html");
    fs.writeFileSync(out, sample.html);
    console.log(`  preview written to ${path.relative(process.cwd(), out)} (open it in a browser)\n\nRe-run with --test=you@example.com to send one, or --apply to send to the list.`);
    return;
  }

  const messages = recipients.map((to) => {
    const unsub = unsubscribeUrl(to);
    const { html, text } = wrapNewsletter({ ...issue, ...rendered }, unsub);
    return {
      to,
      subject: issue.subject,
      html,
      text,
      headers: { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    };
  });
  const results = await resendBatch(messages);
  console.log(`  accepted by Resend: ${results.length}`);
  if (APPLY) {
    sent[slug] = { at: new Date().toISOString(), count: recipients.length };
    fs.writeFileSync(SENT_LEDGER, JSON.stringify(sent, null, 2) + "\n");
    console.log(`  recorded in content/newsletter/.sent.json`);
  }
}

run().catch((err) => { console.error(err.message ?? err); process.exit(1); });
