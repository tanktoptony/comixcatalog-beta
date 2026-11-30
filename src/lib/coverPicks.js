// Members pick covers for their own books that have none on the site.
//
// Candidates (cover_candidates, migration 0123) are covers found outside the
// normal ComicVine match: other ComicVine volumes the matcher missed, and
// comic shop product images. A member only ever sees candidates for issues
// they own, and their pick is the evidence: they are holding the book.
// Rules here are pure so the route, the email script and the tests agree.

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
// (or who answered "None of these"), can photograph their copy. The photo is
// checked by the same model the cover scanner uses, then becomes the issue's
// cover for everyone (match_confidence member_photo).

export const PHOTO_DAILY_LIMIT = 30;
export const PHOTO_MIN_HEIGHT = 300;
const OPEN_ANSWER = Symbol("open");

// Books that get the photo prompt: blank on the site, and either no candidate
// on file or the member said none of the candidates is theirs. A book with
// candidates the member hasn't answered stays in the pick list instead.
// picks: [{ gcd_issue_id, candidate_id, canonical_cover_id }] for this member.
export function photoBookIds({ blankIssueIds = [], candidateIssueIds = [], picks = [] }) {
  const withCandidates = new Set(candidateIssueIds.map(toId).filter(Boolean));
  const answer = new Map();
  for (const p of picks) {
    const id = toId(p?.gcd_issue_id);
    if (id) answer.set(id, p.candidate_id == null && p.canonical_cover_id == null ? "none" : OPEN_ANSWER);
  }
  const out = [];
  for (const raw of blankIssueIds) {
    const id = toId(raw);
    if (!id || out.includes(id)) continue;
    if (answer.get(id) === OPEN_ANSWER) continue; // already picked or photographed
    if (withCandidates.has(id) && answer.get(id) !== "none") continue;
    out.push(id);
  }
  return out;
}

// Every number in an issue label: GCD's "12 (13)" or "40 (340)" carries the
// printed number and the series count, and either can be on the cover.
const issueNumbers = (value) => new Set((String(value ?? "").match(/\d+/g) ?? []).map((n) => String(Number(n))));

function titleTokenSet(value) {
  return new Set(String(value ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/)
    .filter((t) => t && t !== "the"));
}

// True when one title's words all appear in the other ("Kamandi" vs
// "Kamandi, the Last Boy on Earth"), or they share at least a third of them.
export function titlesAgree(left, right) {
  const a = titleTokenSet(left);
  const b = titleTokenSet(right);
  if (!a.size || !b.size) return false;
  const shared = [...a].filter((t) => b.has(t)).length;
  if (shared === Math.min(a.size, b.size)) return true;
  return shared / new Set([...a, ...b]).size >= 1 / 3;
}

// The model's reading of the photo against the book the member says it is.
// It refuses what it can tell is wrong: not a comic cover at all, a confident
// reading of a different title AND number, or of the same title with a
// different number (the issue next to it on the shelf is the likeliest
// mistake). A foreign or misread title with the right number, a cover with
// no readable number, or a low-confidence read still goes through: the
// member owns the book and is holding it.
export function photoCheck(extracted, { seriesName, issueNumber }) {
  if (!extracted || extracted.is_comic_cover !== true) return { ok: false, reason: "not_a_cover" };
  if (extracted.confidence === "low") return { ok: true };
  const titleOk = titlesAgree(extracted.series_title, seriesName);
  const ours = issueNumbers(issueNumber);
  const theirs = issueNumbers(extracted.issue_number);
  const numberOk = !ours.size || !theirs.size || [...theirs].some((n) => ours.has(n));
  if (numberOk) return { ok: true };
  const read = [titleOk ? seriesName : extracted.series_title, `#${[...theirs][0]}`].filter(Boolean).join(" ").trim();
  return { ok: false, reason: titleOk ? "different_issue" : "different_book", read };
}

export function photoCheckMessage(result, bookTitle) {
  if (result.reason === "not_a_cover") return "That doesn't look like a comic cover. Try a photo of the front cover, flat and filling the frame.";
  if (result.reason === "different_book" || result.reason === "different_issue") return `That looks like ${result.read || "a different book"}, not ${bookTitle}. Try a photo of the front cover of this one.`;
  return "That photo couldn't be used. Try another.";
}

// The site shows a book blank when its card cover is missing or the
// placeholder (the library stores "/fallback-cover.png" in its place).
export function isBlankCover(url) {
  return !url || /fallback/.test(String(url));
}

// Only a member's own library photos may be reused, and only from our bucket.
export function isOwnLibraryPhoto(url, supabaseUrl) {
  if (typeof url !== "string" || !supabaseUrl) return false;
  const prefix = `${String(supabaseUrl).replace(/\/+$/, "")}/storage/v1/object/public/comic-covers/`;
  return url.startsWith(prefix) && !url.slice(prefix.length).includes("..");
}

export function storagePathForPhoto({ seriesGcdId, gcdIssueId, userId, stamp }) {
  const who = String(userId ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 8) || "member";
  return `photos/series-${toId(seriesGcdId) ?? "unknown"}/${toId(gcdIssueId)}-${who}-${stamp}.jpg`;
}

export function canonicalRowForPhoto({ issue, series, storagePath, username, userId, stamp }) {
  const gcdIssueId = toId(issue?.gcd_id);
  return {
    source: "member_photo",
    source_issue_url: `member-photo:gcd-${gcdIssueId}:${userId}:${stamp}`,
    external_issue_id: null,
    series_title: series?.name ?? null,
    issue_number: issue?.issue_number ?? null,
    publisher: series?.publisher ?? null,
    series_year: Number.isInteger(Number(series?.year_began)) && series?.year_began != null ? Number(series.year_began) : null,
    series_gcd_id: toId(issue?.series_gcd_id),
    gcd_issue_id: gcdIssueId,
    original_cover_url: null,
    storage_path: storagePath,
    comicvine_volume_id: null,
    match_confidence: "member_photo",
    description: `Photo of ${username ? `@${username}` : "a member"}'s copy`.slice(0, 500),
  };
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
  const text = [greeting, "", first, "", second, "", ...shown.map((t) => `- ${t}`), ...(more ? [`- ${more}`] : []), "", `Pick your covers: ${url}`, "", "Thanks,", "Tony", "ComixCatalog", "", `Unsubscribe from tips and collection updates: ${unsubscribeUrl}`].join("\n");
  const list = [...shown.map((t) => escapeHtml(t)), ...(more ? [escapeHtml(more)] : [])].map((t) => `<li style="margin:0 0 4px">${t}</li>`).join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:0;background:#f3f3f3"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f3f3"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff"><tr><td style="padding:18px 24px;background:#0b0d12;color:#f5c518;font-family:Arial,sans-serif;font-size:20px;font-weight:bold">ComixCatalog</td></tr><tr><td style="padding:24px;font-family:Arial,sans-serif;color:#222;font-size:16px"><p style="margin:0 0 16px">${escapeHtml(greeting)}</p><p style="margin:0 0 16px">${escapeHtml(first)}</p><p style="margin:0 0 16px">${escapeHtml(second)}</p><ul style="margin:0 0 20px;padding-left:20px">${list}</ul><p style="margin:0 0 20px"><a href="${escapeHtml(url)}" style="display:inline-block;padding:11px 17px;background:#f5c518;color:#111;font-weight:bold;text-decoration:none;border-radius:4px">Pick your covers</a></p><p style="margin:0">Thanks,<br>Tony<br>ComixCatalog</p></td></tr><tr><td style="padding:16px 24px;background:#f7f7f7;font-family:Arial,sans-serif;font-size:12px;color:#666"><a href="${escapeHtml(unsubscribeUrl)}" style="color:#666">Unsubscribe from tips and collection updates</a></td></tr></table></td></tr></table></body></html>`;
  return { to: email, subject: count === 1 ? "Which cover is your book?" : `Which covers are your ${count} books?`, text, html, headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` } };
}
