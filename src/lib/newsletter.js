// Newsletter plumbing shared by the API routes and scripts/sendNewsletter.js.
//
// Unsubscribe links are signed, not stored: token = HMAC-SHA256(email) under
// a key derived from the service-role secret. Nothing about the key leaks
// through an HMAC, it needs no new column (migrations are hand-applied by
// the founder) and no new secret in GitHub/Vercel. If a dedicated secret is
// ever added, set NEWSLETTER_UNSUB_SECRET and existing links keep working
// only until the next send, which is fine.
//
// Sending goes through Resend's HTTP API directly (no SDK dependency).
// RESEND_API_KEY and RESEND_FROM_EMAIL live in .env.local / repo secrets /
// Vercel, never in a file. See .env.example.

import { createHmac, timingSafeEqual } from "node:crypto";
import { socialFollowHtml, socialFollowText } from "./emailFooter.js";

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.comixcatalog.com").replace(/\/+$/, "");
export const REPLY_TO_EMAIL = process.env.RESEND_REPLY_TO || "comixcatalog@gmail.com";

function unsubKey() {
  const secret = process.env.NEWSLETTER_UNSUB_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("no secret available for unsubscribe tokens");
  return createHmac("sha256", "comixcatalog-newsletter-unsubscribe").update(secret).digest();
}

export function unsubscribeToken(email) {
  return createHmac("sha256", unsubKey()).update(String(email).trim().toLowerCase()).digest("base64url");
}

export function verifyUnsubscribeToken(email, token) {
  if (!email || !token) return false;
  const expected = Buffer.from(unsubscribeToken(email));
  const given = Buffer.from(String(token));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function unsubscribeUrl(email) {
  const e = Buffer.from(String(email).trim().toLowerCase()).toString("base64url");
  return `${SITE_URL}/api/newsletter/unsubscribe?e=${e}&t=${unsubscribeToken(email)}`;
}

export function emailFromParam(e) {
  try {
    return Buffer.from(String(e), "base64url").toString("utf8").trim().toLowerCase();
  } catch {
    return null;
  }
}

export function parseNewsletter(markdown) {
  const m = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) throw new Error("missing frontmatter block");
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!meta.subject) throw new Error('frontmatter needs "subject"');
  return { subject: meta.subject, preheader: meta.preheader ?? "", body: m[2].trim() };
}

export function escapeNewsletterHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function newsletterInline(s) {
  return escapeNewsletterHtml(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" style="color:#0b1e6b">$1</a>');
}

// Tiny Markdown -> email HTML. Inline styles only; email clients ignore
// stylesheets. Mirrors what src/components/Markdown.jsx supports.
export function renderNewsletter(body) {
  const blocks = body.split(/\n\s*\n/);
  const html = [];
  const text = [];
  for (const raw of blocks) {
    const b = raw.trim();
    if (!b) continue;
    const img = b.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (img) { html.push(`<p style="margin:0 0 18px"><img src="${img[2]}" alt="${escapeNewsletterHtml(img[1])}" style="max-width:100%;height:auto;border-radius:8px"></p>`); text.push(`[image: ${img[1]}] ${img[2]}`); continue; }
    if (b.startsWith("### ")) { html.push(`<h3 style="font-size:17px;margin:22px 0 8px">${newsletterInline(b.slice(4))}</h3>`); text.push(b.slice(4).toUpperCase()); continue; }
    if (b.startsWith("## ")) { html.push(`<h2 style="font-size:20px;margin:26px 0 10px">${newsletterInline(b.slice(3))}</h2>`); text.push(b.slice(3).toUpperCase()); continue; }
    if (b.split("\n").every((l) => l.startsWith("- "))) {
      html.push(`<ul style="margin:0 0 18px;padding-left:22px">${b.split("\n").map((l) => `<li style="margin:4px 0">${newsletterInline(l.slice(2))}</li>`).join("")}</ul>`);
      text.push(b.split("\n").map((l) => `  * ${l.slice(2)}`).join("\n")); continue;
    }
    html.push(`<p style="margin:0 0 18px">${newsletterInline(b).replace(/\n/g, "<br>")}</p>`);
    text.push(b.replace(/\*\*|\*/g, "").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)"));
  }
  return { html: html.join("\n"), text: text.join("\n\n") };
}

export function wrapNewsletter({ subject, preheader, html, text }, unsub) {
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeNewsletterHtml(subject)}</title></head>
<body style="margin:0;background:#f4f4f6;font:16px/1.55 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a">
<span style="display:none;max-height:0;overflow:hidden;color:transparent">${escapeNewsletterHtml(preheader)}</span>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" style="max-width:600px;width:100%;background:#fff;border-radius:12px" cellspacing="0" cellpadding="0">
<tr><td style="padding:26px 30px 8px;font-weight:900;font-size:18px;letter-spacing:.04em;color:#0b1e6b">COMIX<span style="color:#c99a1a">CATALOG</span></td></tr>
<tr><td style="padding:8px 30px 26px">${html}</td></tr>
<tr><td style="padding:18px 30px 26px;border-top:1px solid #e6e6ea;font-size:12px;color:#666">
You get this because you signed up at <a href="${SITE_URL}" style="color:#0b1e6b">comixcatalog.com</a>. Written by Tony, who builds the site.<br>
${socialFollowHtml()}<br><br>
<a href="${unsub}" style="color:#666">Unsubscribe</a> (one click, works the first time).
</td></tr></table></td></tr></table></body></html>`;
  const plain = `${text}\n\n--\nYou get this because you signed up at ${SITE_URL}.\n${socialFollowText()}\nUnsubscribe: ${unsub}\n`;
  return { html: page, text: plain };
}

export function withReplyTo(message) {
  return { ...message, reply_to: message.reply_to ?? REPLY_TO_EMAIL };
}

// Resend batch send. `messages` is an array of { to, subject, html, text,
// headers, reply_to }. Resend accepts up to 100 per batch call. Missing
// reply_to values are filled with the shared ComixCatalog address.
export async function resendBatch(messages) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  const from = process.env.RESEND_FROM_EMAIL || "ComixCatalog <hello@comixcatalog.com>";
  const out = [];
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100).map((m) => ({ from, ...withReplyTo(m) }));
    const res = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "User-Agent": "ComixCatalog/1.0",
      },
      body: JSON.stringify(chunk),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Resend ${res.status}: ${json?.message ?? JSON.stringify(json).slice(0, 200)}`);
    out.push(...(json?.data ?? []));
  }
  return out;
}
