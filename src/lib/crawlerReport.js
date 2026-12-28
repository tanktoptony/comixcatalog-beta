// Monday crawler report: what Vercel billed this week and who drove the last
// day of traffic, with plain-language suggestions for firewall rules. It only
// reads. Nothing here changes the firewall; Tony approves each rule.
//
// Data comes from the free 24-hour firewall traffic view (longer windows need
// the paid Observability Plus add-on) and the billing charges API.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export const VERCEL_CLI = "vercel@69.10.0";
export const OWN_HOSTS = new Set(["www.comixcatalog.com", "comixcatalog.com"]);
export const STRAY_HOST_MIN = 10_000;
export const SPEND_JUMP = 0.25;
const DAY = 24 * 60 * 60 * 1000;

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const money = (n) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const count = (n) => Number(n || 0).toLocaleString("en-US");

// Vercel returns charges as JSON lines in the FOCUS format.
export function parseCharges(text) {
  return String(text || "").split("\n").map((line) => line.trim()).filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

export function summarizeCharges(rows, now = Date.now()) {
  const weekStart = now - 7 * DAY;
  const priorStart = now - 14 * DAY;
  let week = 0;
  let prior = 0;
  const byService = new Map();
  const cycleStart = rows.reduce((latest, row) => (row.BillingPeriodStart > latest ? row.BillingPeriodStart : latest), "");
  let cycle = 0;
  for (const row of rows) {
    const cost = Number(row.BilledCost) || 0;
    const start = Date.parse(row.ChargePeriodStart);
    if (row.BillingPeriodStart === cycleStart) cycle += cost;
    if (!Number.isFinite(start)) continue;
    if (start >= weekStart && start < now) {
      week += cost;
      const name = row.ServiceName || row.ChargeDescription || "Other";
      byService.set(name, (byService.get(name) || 0) + cost);
    } else if (start >= priorStart && start < weekStart) prior += cost;
  }
  const services = [...byService].map(([name, cost]) => ({ name, cost })).filter((s) => s.cost >= 0.01).sort((a, b) => b.cost - a.cost).slice(0, 6);
  return { week, prior, cycle, cycleStart: cycleStart || null, services };
}

export function topList(traffic, dimension) {
  return traffic?.topLists?.find((list) => list.dimension === dimension)?.rows || [];
}

export function botProtectionMode(rulesets) {
  const ruleset = rulesets?.rulesets?.find((r) => r.id === "bot-protection");
  if (!ruleset) return "unknown";
  if (!ruleset.enabled) return "off";
  return ruleset.action || "on";
}

// Addresses a live custom rule already denies outright (one condition: host equals X).
export function blockedHosts(rules) {
  const hosts = new Set();
  for (const rule of rules?.rules || []) {
    if (!rule.active || rule.action?.mitigate?.action !== "deny") continue;
    for (const group of rule.conditionGroup || []) {
      const [only, ...rest] = group.conditions || [];
      if (only && !rest.length && only.type === "host" && only.op === "eq" && !only.neg) hosts.add(String(only.value));
    }
  }
  return hosts;
}

export function crawlerFindings({ traffic, rulesets, rules, charges }) {
  const findings = [];
  const blocked = blockedHosts(rules);
  for (const row of topList(traffic, "host")) {
    if (OWN_HOSTS.has(row.value) || blocked.has(row.value) || row.total < STRAY_HOST_MIN) continue;
    findings.push(`${count(row.total)} requests went to ${row.value}, an address members never use. Suggest: deny every request to that address.`);
  }
  const mode = botProtectionMode(rulesets);
  const logged = Number(traffic?.stats?.log) || 0;
  if (mode === "off") findings.push("Vercel's Bot Protection is off. Suggest: turn it on in watch-only mode.");
  else if (mode === "log" && logged > 0) findings.push(`Bot Protection flagged ${count(logged)} requests in watch-only mode. Suggest: switch it to challenge, which makes them pass a browser check and isn't billed when it stops them.`);
  if (charges && charges.prior > 1 && charges.week > charges.prior * (1 + SPEND_JUMP)) {
    findings.push(`Vercel usage was ${money(charges.week)} this week, up from ${money(charges.prior)} the week before.`);
  }
  return findings;
}

function listHtml(title, rows, limit = 5) {
  const items = rows.slice(0, limit).map((row) => `<li>${escapeHtml(row.value)}: ${count(row.total)}</li>`).join("");
  return `<p><strong>${title}</strong></p><ul>${items || "<li>None</li>"}</ul>`;
}

export function crawlerReportHtml(report) {
  if (report.skipped) return `<h2>Crawlers and Vercel cost</h2><p>${escapeHtml(report.skipped)}</p>`;
  const { traffic, countries, charges, rulesets } = report;
  const stats = traffic?.stats || {};
  const findings = crawlerFindings(report);
  let html = "<h2>Crawlers and Vercel cost</h2>";
  if (charges) {
    const services = charges.services.map((s) => `${escapeHtml(s.name)} ${money(s.cost)}`).join(", ");
    html += `<p>Vercel usage: <strong>${money(charges.week)}</strong> in the last 7 days (week before: ${money(charges.prior)}). This billing cycle so far: ${money(charges.cycle)}.${services ? ` Biggest: ${services}.` : ""}</p>`;
  } else html += "<p>Vercel charges could not be loaded this week.</p>";
  html += `<p>Last 24 hours: ${count(stats.allow)} requests allowed, ${count(stats.deny)} denied, ${count(stats.challenge)} challenged, ${count(stats.log)} flagged in watch-only mode. Bot Protection is ${escapeHtml(botProtectionMode(rulesets))}.</p>`;
  html += findings.length
    ? `<p><strong>Suggested blocks (reply yes to any):</strong></p><ul>${findings.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>`
    : "<p>No new blocks suggested.</p>";
  const blocked = blockedHosts(report.rules);
  html += listHtml("Addresses", topList(traffic, "host").map((row) => (blocked.has(row.value) ? { ...row, value: `${row.value} (blocked)` } : row)));
  html += listHtml("Pages", topList(traffic, "path"));
  html += listHtml("Countries", countries || []);
  html += listHtml("Browsers claimed", topList(traffic, "user-agent"));
  html += listHtml("Networks", topList(traffic, "asn"));
  html += listHtml("Search and AI bots (verified)", topList(traffic, "bot"));
  return html;
}

async function vercelJson(args, token, scope) {
  const { stdout } = await run("npx", ["--yes", VERCEL_CLI, ...args, "--json", "--token", token, "--scope", scope], {
    maxBuffer: 20 * 1024 * 1024, timeout: 180_000, shell: process.platform === "win32", env: { ...process.env, MSYS_NO_PATHCONV: "1" },
  });
  return JSON.parse(stdout);
}

export async function loadCrawlerReport({ token, teamId, project = "comixcatalog-beta", now = Date.now(), fetchImpl = fetch } = {}) {
  if (!token || !teamId) return { skipped: "Skipped: VERCEL_TOKEN or VERCEL_TEAM_ID is not set in GitHub secrets." };
  const [traffic, countryView, rulesets, rules, chargeText] = await Promise.all([
    vercelJson(["firewall", "traffic", "list", "-p", project], token, teamId),
    vercelJson(["firewall", "traffic", "inspect", "action", "allow", "--group-by", "country", "-n", "8", "-p", project], token, teamId).catch(() => null),
    vercelJson(["firewall", "managed-rulesets", "list", "-p", project], token, teamId).catch(() => null),
    vercelJson(["firewall", "rules", "list", "-p", project], token, teamId).catch(() => null),
    (async () => {
      const params = new URLSearchParams({ teamId, from: new Date(now - 40 * DAY).toISOString(), to: new Date(now).toISOString() });
      const res = await fetchImpl(`https://api.vercel.com/v1/billing/charges?${params}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`charges ${res.status}`);
      return res.text();
    })().catch(() => null),
  ]);
  const countries = (countryView?.breakdown?.groups || []).map((g) => ({ value: g.value, total: g.total }));
  const charges = chargeText == null ? null : summarizeCharges(parseCharges(chargeText), now);
  return { traffic, countries, rulesets, rules, charges };
}
