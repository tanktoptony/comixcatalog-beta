// "Comment FOUNDER" auto-reply. Someone comments FOUNDER on one of our
// Instagram posts; we send them one private reply (a DM) with the founding
// invite. It only ever answers a person who asked by commenting, one reply per
// comment, which is what Instagram's private replies API is for. It never
// follows, likes, comments publicly, or messages anyone who didn't ask.
//
// Polling, not webhooks: Meta only delivers comment webhooks to apps that have
// passed App Review, while reading our own comments and sending private
// replies works on our own account (Tony approved this build 2027-01-01).
//
// Dry run is the default. Use --apply or IG_COMMENT_REPLIES_LIVE=true to send.

import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "..", ".env.local"), quiet: true });

export const GRAPH = "https://graph.facebook.com/v21.0";
export const LEDGER_PATH = path.join(__dirname, "igComments", "replied.json");
// Instagram allows a private reply up to 7 days after the comment.
export const REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const LEDGER_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
export const OWN_USERNAME = "comixcatalog";

export const REPLY_TEXT = [
  "Hey, thanks for the comment! Here's your founding invite: comixcatalog.com/ig/founder",
  "",
  "The first 100 collectors get a free lifetime membership, a 5% selling fee for life (instead of 8%), a numbered Founding Collector badge, your name on the Roll of Honor, and a first look at new features as they roll out.",
  "",
  "Any questions, just reply here. Tony",
].join("\n");

// FOUNDER or FOUNDERS as a word, any case. "cofounder" or "foundry" don't count.
export function asksForInvite(text) {
  return /(^|[^a-z0-9])founders?([^a-z0-9]|$)/i.test(String(text ?? ""));
}

export function readLedger(file = LEDGER_PATH) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(data?.replied) ? data : { replied: [] };
  } catch {
    return { replied: [] };
  }
}

export function pruneLedger(ledger, now = new Date()) {
  const cutoff = new Date(now).getTime() - LEDGER_KEEP_MS;
  return { replied: (ledger?.replied ?? []).filter((row) => Date.parse(row.at) >= cutoff) };
}

// Comments that asked, are inside the reply window, aren't ours, and haven't
// been answered (or permanently failed) before.
export function selectReplyTargets(comments, ledger, now = new Date(), ownUsername = OWN_USERNAME) {
  const nowMs = new Date(now).getTime();
  const done = new Set((ledger?.replied ?? []).map((row) => row.comment_id));
  const seen = new Set();
  return (comments ?? []).filter((c) => {
    if (!c?.id || done.has(c.id) || seen.has(c.id)) return false;
    seen.add(c.id);
    if (String(c.username ?? "").toLowerCase() === ownUsername) return false;
    const at = Date.parse(c.timestamp);
    if (!Number.isFinite(at) || nowMs - at > REPLY_WINDOW_MS) return false;
    return asksForInvite(c.text);
  });
}

// Errors that mean the token or the app can't do this at all. Stop the run
// loudly instead of marking every comment as failed.
export function isAccessError(error) {
  const code = Number(error?.code);
  return code === 190 || code === 10 || code === 200 || code === 3 || (code >= 200 && code < 300);
}

async function graphJson(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return { error: { message: `non-JSON (${response.status}): ${text.slice(0, 200)}` } }; }
}

async function graphGet(url, fetchImpl) {
  const data = await graphJson(await fetchImpl(url));
  if (data.error) {
    const err = new Error(`Instagram: ${data.error.message}`);
    err.graph = data.error;
    throw err;
  }
  return data;
}

export async function fetchRecentComments({ igUserId, token, now = new Date(), fetchImpl = fetch }) {
  const nowMs = new Date(now).getTime();
  const media = await graphGet(`${GRAPH}/${igUserId}/media?fields=id,timestamp&limit=20&access_token=${encodeURIComponent(token)}`, fetchImpl);
  const recent = (media.data ?? []).filter((m) => nowMs - Date.parse(m.timestamp) <= REPLY_WINDOW_MS + 24 * 60 * 60 * 1000);
  const comments = [];
  for (const m of recent) {
    let url = `${GRAPH}/${m.id}/comments?fields=id,text,timestamp,username&limit=50&access_token=${encodeURIComponent(token)}`;
    for (let page = 0; url && page < 10; page += 1) {
      const data = await graphGet(url, fetchImpl);
      for (const c of data.data ?? []) comments.push({ ...c, media_id: m.id });
      url = data.paging?.next ?? null;
    }
  }
  return comments;
}

export async function sendPrivateReply({ commentId, token, text = REPLY_TEXT, fetchImpl = fetch }) {
  const response = await fetchImpl(`${GRAPH}/me/messages?access_token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text } }),
  });
  return graphJson(response);
}

export async function run({ live = false, now = new Date(), fetchImpl = fetch, ledgerPath = LEDGER_PATH, log = console.log } = {}) {
  const token = process.env.INSTAGRAM_ACCESS_TOKEN;
  const igUserId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  if (!token || !igUserId) throw new Error("INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_BUSINESS_ACCOUNT_ID are required.");

  const ledger = pruneLedger(readLedger(ledgerPath), now);
  const comments = await fetchRecentComments({ igUserId, token, now, fetchImpl });
  const targets = selectReplyTargets(comments, ledger, now);
  log(`${comments.length} recent comments, ${targets.length} asking for the invite.`);

  let sent = 0;
  for (const c of targets) {
    if (!live) {
      log(`dry run: would reply to comment ${c.id} on media ${c.media_id}`);
      continue;
    }
    const result = await sendPrivateReply({ commentId: c.id, token, fetchImpl });
    if (result.error) {
      if (isAccessError(result.error)) throw new Error(`Instagram refused private replies (${result.error.code}): ${result.error.message}`);
      // Already answered, comment deleted, user blocks messages: don't retry.
      ledger.replied.push({ comment_id: c.id, at: new Date(now).toISOString(), status: "failed", reason: String(result.error.message).slice(0, 160) });
      log(`comment ${c.id}: not sent (${result.error.message})`);
      continue;
    }
    ledger.replied.push({ comment_id: c.id, at: new Date(now).toISOString(), status: "sent" });
    sent += 1;
    log(`comment ${c.id}: invite sent`);
  }

  if (live) {
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  }
  return { comments: comments.length, targets: targets.length, sent };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const live = process.argv.includes("--apply") || process.env.IG_COMMENT_REPLIES_LIVE === "true";
  run({ live }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
