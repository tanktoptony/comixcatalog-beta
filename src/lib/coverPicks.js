// Members pick covers for their own books that have none on the site.
//
// Candidates (cover_candidates, migration 0123) are covers found outside the
// normal ComicVine match: other ComicVine volumes the matcher missed, and
// comic shop product images. A member only ever sees candidates for issues
// they own, and their pick is the evidence: they are holding the book.
// Rules here are pure so the route, the email script and the tests agree.
import { socialFollowHtml, socialFollowText } from "./emailFooter.js";

export const SITE_URL = "https://www.comixcatalog.com";
export const PICK_PATH = "/covers/pick";
export const MAX_CANDIDATES_PER_BOOK = 8;

const toId = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// The books a member still has to look at: owned, a candidate on file, no
// cover on the site yet, and no answer from this member.
export function openPickBooks({ ownedIssueIds = [], candidates = [], coveredIssueIds = [], pickedIssueIds = [] }) {
  const owned = new Set(ownedIssueIds.map(toId).filter(Boolean));
  const covered = new Set(coveredIssueIds.map(toId).filter(Boolean));
  const picked = new Set(pickedIssueIds.map(toId).filter(Boolean));
  const byIssue = new Map();
  for (const c of candidates) {
    const id = toId(c?.gcd_issue_id);
    if (!id || !owned.has(id) || covered.has(id) || picked.has(id)) continue;
    if (!byIssue.has(id)) byIssue.set(id, []);
    byIssue.get(id).push(c);
  }
  return [...byIssue.entries()].map(([gcdIssueId, list]) => ({
    gcdIssueId,
    candidates: list
      .slice()
      .sort((a, b) => (Number(a.is_variant) - Number(b.is_variant)) || (Number(a.sort_order) - Number(b.sort_order)) || (Number(a.id) - Number(b.id)))
      .slice(0, MAX_CANDIDATES_PER_BOOK),
  }));
}

export function storagePathForPick({ seriesGcdId, gcdIssueId, candidateId }) {
  return `picks/series-${toId(seriesGcdId) ?? "unknown"}/${toId(gcdIssueId)}-${toId(candidateId)}.jpg`;
}

// The canonical_covers row a picked candidate becomes. comicvine_volume_id
// stays null on purpose: the volume repair job moves rows by volume pin, and
// a picked cover belongs to this issue, not to whatever series pins that
// volume. source_issue_url is unique in the table, so it carries the issue.
export function canonicalRowForPick({ candidate, issue, series, storagePath, username }) {
  const gcdIssueId = toId(issue?.gcd_id);
  return {
    source: candidate.source === "comicvine" ? "comicvine" : "retailer",
    source_issue_url: `${candidate.page_url || candidate.image_url}#gcd-${gcdIssueId}`,
    external_issue_id: null,
    series_title: series?.name ?? null,
    issue_number: issue?.issue_number ?? null,
    publisher: series?.publisher ?? null,
    series_year: Number.isInteger(Number(series?.year_began)) ? Number(series.year_began) : null,
    series_gcd_id: toId(issue?.series_gcd_id),
    gcd_issue_id: gcdIssueId,
    original_cover_url: candidate.image_url,
    storage_path: storagePath,
    comicvine_volume_id: null,
    match_confidence: "member_pick",
    description: `Picked by ${username ? `@${username}` : "a member"} from ${candidate.label}`.slice(0, 500),
  };
}

// ── Photo of my copy ──
// A member who owns a book the site shows blank, with no candidate to pick
// (or who answered "None of these"), can photograph their copy. The photo
// shows on their own copy in their library only; the public cover stays the
// sourced one (Tony, 2026-12-02).

export const PHOTO_MIN_HEIGHT = 300;

// Which of the member's copies a photo goes on: the one they named, else the
// first with no photo of its own, else the first. Null when they own none
// (or named a copy that isn't theirs).
export function pickPhotoCopy(copies = [], collectionId = null) {
  const list = (copies ?? []).filter((copy) => copy?.id);
  if (collectionId) return list.find((copy) => String(copy.id) === String(collectionId)) ?? null;
  return list.find((copy) => !copy.user_cover_url) ?? list[0] ?? null;
}
const OPEN_ANSWER = Symbol("open");

// Books that get the photo prompt: blank on the site, and either no candidate
// on file or the member said none of the candidates is theirs. A book with
// candidates the member hasn't answered stays in the pick list instead.
// A book whose copy already shows a picture of the member's own is done.
// picks: [{ gcd_issue_id, candidate_id, canonical_cover_id }] for this member.
export function photoBookIds({ blankIssueIds = [], candidateIssueIds = [], picks = [], photographedIssueIds = [] }) {
  const withCandidates = new Set(candidateIssueIds.map(toId).filter(Boolean));
  const photographed = new Set(photographedIssueIds.map(toId).filter(Boolean));
  const answer = new Map();
  for (const p of picks) {
    const id = toId(p?.gcd_issue_id);
    if (id) answer.set(id, p.candidate_id == null && p.canonical_cover_id == null ? "none" : OPEN_ANSWER);
  }
  const out = [];
  for (const raw of blankIssueIds) {
    const id = toId(raw);
    if (!id || out.includes(id) || photographed.has(id)) continue;
    if (answer.get(id) === OPEN_ANSWER) continue; // already picked
    if (withCandidates.has(id) && answer.get(id) !== "none") continue;
    out.push(id);
  }
  return out;
}

// The site shows a book blank when its card cover is missing or the
// placeholder (the library stores "/fallback-cover.png" in its place).
export function isBlankCover(url) {
  return !url || /fallback/.test(String(url));
}

// Which of these issues the site shows with no cover, asked of the same
// library route members' shelves use, so the answer matches what they see.
// A failed or partial answer throws: reading "no answer" as "blank" would
// prompt for photos of books that have covers.
export async function blankOnSiteIds(ids, { baseUrl, fetchImpl = fetch, batchSize = 400 }) {
  const blank = [];
  const list = [...new Set(ids.map(toId).filter(Boolean))];
  for (let i = 0; i < list.length; i += batchSize) {
    const batch = list.slice(i, i + batchSize);
    const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, "")}/api/library-hydrate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comic_ids: [], gcd_issue_ids: batch }),
    });
    if (!res.ok) throw new Error(`library-hydrate answered ${res.status}`);
    const body = await res.json();
    if (!body?.items) throw new Error("library-hydrate answered without items");
    for (const id of batch) {
      const item = body.items[`gcd-${id}`];
      if (item && isBlankCover(item.cover)) blank.push(id);
    }
  }
  return blank;
}

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

// books: [{ title }] for the member's open books, most first.
export function buildCoverPickEmail({ email, username, books = [], unsubscribeUrl, campaign = "cover-picks-2026-11" }) {
  const count = books.length;
  const url = `${SITE_URL}${PICK_PATH}?utm_source=email&utm_medium=lifecycle&utm_campaign=${encodeURIComponent(campaign)}`;
  const greeting = username ? `Hi ${username},` : "Hi,";
  const noun = count === 1 ? "book" : "books";
  const first = `${count} ${noun} in your collection still ${count === 1 ? "has" : "have"} no cover on ComixCatalog. They aren't in the database we usually pull covers from, so I went looking in other places and found some likely matches.`;
  const second = `You have the books, so you know which cover is yours. Tap the one that matches, or "None of these". Your pick goes up on the site for everyone.`;
  const shown = books.slice(0, 5).map((b) => b.title).filter(Boolean);
  const more = count > shown.length ? `and ${count - shown.length} more` : "";
  const text = [greeting, "", first, "", second, "", ...shown.map((t) => `- ${t}`), ...(more ? [`- ${more}`] : []), "", `Pick your covers: ${url}`, "", "Thanks,", "Tony", "ComixCatalog", "", socialFollowText(), `Unsubscribe from tips and collection updates: ${unsubscribeUrl}`].join("\n");
  const list = [...shown.map((t) => escapeHtml(t)), ...(more ? [escapeHtml(more)] : [])].map((t) => `<li style="margin:0 0 4px">${t}</li>`).join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:0;background:#f3f3f3"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f3f3"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff"><tr><td style="padding:18px 24px;background:#0b0d12;color:#f5c518;font-family:Arial,sans-serif;font-size:20px;font-weight:bold">ComixCatalog</td></tr><tr><td style="padding:24px;font-family:Arial,sans-serif;color:#222;font-size:16px"><p style="margin:0 0 16px">${escapeHtml(greeting)}</p><p style="margin:0 0 16px">${escapeHtml(first)}</p><p style="margin:0 0 16px">${escapeHtml(second)}</p><ul style="margin:0 0 20px;padding-left:20px">${list}</ul><p style="margin:0 0 20px"><a href="${escapeHtml(url)}" style="display:inline-block;padding:11px 17px;background:#f5c518;color:#111;font-weight:bold;text-decoration:none;border-radius:4px">Pick your covers</a></p><p style="margin:0">Thanks,<br>Tony<br>ComixCatalog</p></td></tr><tr><td style="padding:16px 24px;background:#f7f7f7;font-family:Arial,sans-serif;font-size:12px;color:#666">${socialFollowHtml()}<br><br><a href="${escapeHtml(unsubscribeUrl)}" style="color:#666">Unsubscribe from tips and collection updates</a></td></tr></table></td></tr></table></body></html>`;
  return { to: email, subject: count === 1 ? "Which cover is your book?" : `Which covers are your ${count} books?`, text, html, headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` } };
}
