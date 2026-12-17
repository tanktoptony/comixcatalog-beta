// "Books we already had" for the Monday email: how often a member asked for
// a book that was in the catalog all along, and how many imported books the
// matcher couldn't place. Both are search and matcher misses, not catalog
// gaps (Dec 16, 2026: 88 of the 103 requests ever settled were already
// there), so the number to watch is whether they fall week over week.

import { fetchAllPages } from "./supabase/fetchAllPages.js";
import { TEST_ACCOUNT_USERNAMES } from "./traction.js";

const DAY = 24 * 60 * 60 * 1000;

const esc = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function inWindow(value, from, to) {
  const at = Date.parse(value ?? "");
  return Number.isFinite(at) && at >= from && at < to;
}

// One book per member: an import retried twice still counts once.
const missKey = (row) => [row.user_id, String(row.series ?? "").trim().toLowerCase(), String(row.issue ?? "").trim().toLowerCase()].join("|");

function weekOf(requests, misses, from, to) {
  const settled = requests.filter((row) => ["already_there", "added"].includes(row.status) && inWindow(row.resolved_at, from, to));
  const weekMisses = misses.filter((row) => inWindow(row.created_at, from, to));
  const notFound = new Map();
  for (const row of weekMisses) if (row.outcome === "not_found") notFound.set(missKey(row), row);
  const aiFound = new Set(weekMisses.filter((row) => row.outcome === "ai_suggested").map(missKey));
  return {
    settled: settled.length,
    alreadyThere: settled.filter((row) => row.status === "already_there").length,
    notFound: notFound.size,
    aiFound: [...notFound.keys()].filter((key) => aiFound.has(key)).length,
    members: new Set([...notFound.values()].map((row) => row.user_id)).size,
    rows: [...notFound.values()],
  };
}

// The last 7 days against the 7 before them. Test accounts are left out by
// the caller (excludeUserIds).
export function buildCatalogMisses({ requests = [], misses = [], excludeUserIds = [], now = Date.now() } = {}) {
  const skip = new Set(excludeUserIds);
  const realRequests = requests.filter((row) => !skip.has(row.user_id));
  const realMisses = misses.filter((row) => !skip.has(row.user_id));
  const thisWeek = weekOf(realRequests, realMisses, now - 7 * DAY, now);
  const lastWeek = weekOf(realRequests, realMisses, now - 14 * DAY, now - 7 * DAY);
  const titles = new Map();
  for (const row of thisWeek.rows) {
    const title = String(row.series ?? "").trim();
    if (!title) continue;
    const entry = titles.get(title.toLowerCase()) ?? { title, members: new Set() };
    entry.members.add(row.user_id);
    titles.set(title.toLowerCase(), entry);
  }
  // Only titles two or more members missed: one member's file is a list of
  // its own oddities, a repeat is a pattern worth fixing.
  const topMissed = [...titles.values()].map(({ title, members }) => ({ title, members: members.size })).filter((row) => row.members > 1)
    .sort((a, b) => b.members - a.members || a.title.localeCompare(b.title)).slice(0, 5);
  const strip = ({ rows, ...rest }) => rest;
  return {
    thisWeek: strip(thisWeek), lastWeek: strip(lastWeek),
    open: realRequests.filter((row) => row.status === "open").length,
    topMissed,
  };
}

const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : "none settled");

export function catalogMissesHtml(report) {
  const { thisWeek: now, lastWeek: before } = report;
  const requests = now.settled
    ? `<strong>${now.alreadyThere} of ${now.settled}</strong> book requests settled this week were books we already had (${pct(now.alreadyThere, now.settled)})`
    : "No book requests were settled this week";
  const requestsBefore = before.settled ? `${before.alreadyThere} of ${before.settled} the week before` : "none settled the week before";
  const imports = now.notFound
    ? `The importer couldn't place <strong>${now.notFound}</strong> ${now.notFound === 1 ? "book" : "books"} for ${now.members} ${now.members === 1 ? "member" : "members"}; the AI second look found ${now.aiFound} of them`
    : "The importer placed every book it was given this week";
  const top = report.topMissed.length
    ? `<p>Titles more than one member couldn't import: ${report.topMissed.map((row) => `${esc(row.title)} (${row.members} members)`).join(", ")}.</p>`
    : "";
  return `<h2>Books we already had</h2><p>${requests}, ${requestsBefore}. ${report.open} still open.</p><p>${imports} (${before.notFound} the week before).</p>${top}<p>Both are misses by search or the importer, not gaps in the catalog. These should fall week over week.</p>`;
}

export async function loadCatalogMisses(client, now = Date.now()) {
  const since = new Date(now - 14 * DAY).toISOString();
  const { data: testProfiles, error: profileError } = await client.from("profiles").select("id").in("username", TEST_ACCOUNT_USERNAMES);
  if (profileError) throw profileError;
  const requests = await fetchAllPages(() => client.from("catalog_requests").select("id, user_id, status, resolved_at").or(`status.eq.open,resolved_at.gte.${since}`));
  const misses = await fetchAllPages(() => client.from("import_misses").select("id, user_id, series, issue, outcome, created_at").gte("created_at", since).in("outcome", ["not_found", "ai_suggested"]));
  return buildCatalogMisses({ requests, misses, excludeUserIds: (testProfiles ?? []).map((row) => row.id), now });
}
