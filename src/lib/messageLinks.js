// Links inside a message body (Dec 17, 2026).
//
// Messages rendered as plain text, so a link Tony sent a member
// ("https://www.comixcatalog.com/issue/gcd-2065100") couldn't be clicked,
// and every link, ours included, carried the "never pay through a link"
// warning. Now a message is split into text and link parts: our own pages
// open in place (the chat dock stays open), anything else opens in a new
// tab and keeps the warning, and an issue link shows that book's cover card
// under the bubble like an attached book.

const SITE_HOSTS = new Set(["comixcatalog.com", "www.comixcatalog.com"]);

// http(s) URLs, www. URLs, and a bare comixcatalog.com/... path.
const LINK_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"]+|\b(?:www\.)?comixcatalog\.com\/[^\s<>"]*/gi;

// Sentence punctuation that ends a link in running text ("see /issue/1.").
const TRAILING = /[.,!?;:'"’”]+$/;

function trimLink(raw) {
  let link = raw.replace(TRAILING, "");
  // Drop an unbalanced closing bracket: "(see https://x.com/a)" keeps "a".
  for (const [open, close] of [["(", ")"], ["[", "]"]]) {
    while (link.endsWith(close) && link.split(close).length > link.split(open).length) {
      link = link.slice(0, -1).replace(TRAILING, "");
    }
  }
  return link;
}

// { href, internal } for a link's text, or null if it isn't a web link.
export function resolveLink(text) {
  if (typeof text !== "string" || !text) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return null; // not a URL after all: leave it as text
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname.includes(".")) return null;
  const internal = SITE_HOSTS.has(url.hostname.toLowerCase());
  return {
    href: internal ? `${url.pathname}${url.search}${url.hash}` || "/" : url.href,
    internal,
  };
}

// The body as [{ type: "text", text }, { type: "link", text, href, internal }].
export function messageParts(body) {
  const text = typeof body === "string" ? body : "";
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(LINK_PATTERN)) {
    const raw = trimLink(match[0]);
    const link = resolveLink(raw);
    if (!link) continue;
    if (match.index > last) parts.push({ type: "text", text: text.slice(last, match.index) });
    parts.push({ type: "link", text: raw, ...link });
    last = match.index + raw.length;
  }
  if (last < text.length) parts.push({ type: "text", text: text.slice(last) });
  return parts;
}

// Catalog issues a message links to, in order, at most `limit`.
export function linkedIssueIds(body, limit = 3) {
  const ids = [];
  for (const part of messageParts(body)) {
    if (part.type !== "link" || !part.internal) continue;
    const match = part.href.match(/^\/issue\/gcd-(\d{1,9})(?:[/?#]|$)/i);
    if (!match) continue;
    const id = Number(match[1]);
    if (id > 0 && !ids.includes(id)) ids.push(id);
    if (ids.length >= limit) break;
  }
  return ids;
}

// True when a message links somewhere off ComixCatalog (the scam warning).
export function hasOutsideLink(body) {
  return messageParts(body).some((part) => part.type === "link" && !part.internal);
}
