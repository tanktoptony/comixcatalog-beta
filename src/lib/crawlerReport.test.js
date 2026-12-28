import test from "node:test";
import assert from "node:assert/strict";
import { blockedHosts, botProtectionMode, crawlerFindings, crawlerReportHtml, loadCrawlerReport, parseCharges, summarizeCharges } from "./crawlerReport.js";

const NOW = Date.parse("2026-12-28T13:00:00Z");
const charge = (day, cost, service = "Fluid Active CPU", cycle = "2026-12-08T08:00:00.000Z") =>
  ({ BilledCost: cost, ChargePeriodStart: `${day}T08:00:00.000Z`, ServiceName: service, BillingPeriodStart: cycle });

test("parseCharges reads JSON lines and skips broken ones", () => {
  assert.deepEqual(parseCharges('{"a":1}\n\nnot json\n{"b":2}\n'), [{ a: 1 }, { b: 2 }]);
});

test("summarizeCharges splits this week, last week and the cycle", () => {
  const rows = [
    charge("2026-12-27", 3, "Fluid Active CPU"),
    charge("2026-12-25", 1.5, "ISR Writes"),
    charge("2026-12-24", 0.004, "Tiny"),
    charge("2026-12-19", 2),
    charge("2026-12-01", 5, "Fluid Active CPU", "2026-11-08T08:00:00.000Z"),
  ];
  const s = summarizeCharges(rows, NOW);
  assert.equal(s.week, 4.504);
  assert.equal(s.prior, 2);
  assert.equal(s.cycle, 6.504);
  assert.deepEqual(s.services.map((x) => x.name), ["Fluid Active CPU", "ISR Writes"]);
});

const traffic = {
  stats: { allow: 600000, deny: 24000, challenge: 200, log: 90 },
  topLists: [
    { dimension: "host", rows: [{ value: "www.comixcatalog.com", total: 397000 }, { value: "comixcatalog-beta.vercel.app", total: 228000 }, { value: "comixcatalog-beta-abc.vercel.app", total: 104 }] },
    { dimension: "path", rows: [{ value: "/signup", total: 114000 }] },
  ],
};
const rulesets = (enabled, action) => ({ rulesets: [{ id: "owasp", enabled: false }, { id: "bot-protection", enabled, action }] });

test("botProtectionMode reads the ruleset", () => {
  assert.equal(botProtectionMode(rulesets(false, null)), "off");
  assert.equal(botProtectionMode(rulesets(true, "log")), "log");
  assert.equal(botProtectionMode(null), "unknown");
});

test("findings suggest a stray host, Bot Protection and a spend jump, never our own hosts", () => {
  const findings = crawlerFindings({ traffic, rulesets: rulesets(true, "log"), charges: { week: 30, prior: 20 } });
  assert.equal(findings.length, 3);
  assert.match(findings[0], /228,000 requests went to comixcatalog-beta\.vercel\.app/);
  assert.match(findings[1], /switch it to challenge/);
  assert.match(findings[2], /\$30\.00 this week, up from \$20\.00/);
  assert.ok(!findings.some((f) => f.includes("www.comixcatalog.com") || f.includes("-abc.")));
});

const denyHost = (host, active = true) => ({ rules: [
  { active, action: { mitigate: { action: "deny" } }, conditionGroup: [{ conditions: [{ type: "geo_country", op: "inc", value: ["SG"] }] }] },
  { active, action: { mitigate: { action: "deny" } }, conditionGroup: [{ conditions: [{ type: "host", op: "eq", value: host }] }] },
] });

test("an address a live rule already denies is not suggested again, and is marked blocked", () => {
  assert.deepEqual([...blockedHosts(denyHost("comixcatalog-beta.vercel.app"))], ["comixcatalog-beta.vercel.app"]);
  assert.equal(blockedHosts(denyHost("comixcatalog-beta.vercel.app", false)).size, 0);
  const findings = crawlerFindings({ traffic, rulesets: rulesets(true, "challenge"), rules: denyHost("comixcatalog-beta.vercel.app"), charges: null });
  assert.deepEqual(findings, []);
  const html = crawlerReportHtml({ traffic, rulesets: rulesets(true, "challenge"), rules: denyHost("comixcatalog-beta.vercel.app"), countries: [], charges: null });
  assert.ok(html.includes("comixcatalog-beta.vercel.app (blocked): 228,000"));
});

test("no findings when traffic is clean and spend is steady", () => {
  const clean = { stats: { allow: 1000, log: 0 }, topLists: [{ dimension: "host", rows: [{ value: "www.comixcatalog.com", total: 1000 }] }] };
  assert.deepEqual(crawlerFindings({ traffic: clean, rulesets: rulesets(true, "challenge"), charges: { week: 21, prior: 20 } }), []);
});

test("html escapes values and says when nothing is suggested", () => {
  const html = crawlerReportHtml({ traffic: { stats: {}, topLists: [{ dimension: "user-agent", rows: [{ value: "<script>", total: 5 }] }] }, rulesets: rulesets(true, "challenge"), countries: [{ value: "BR", total: 26000 }], charges: null });
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("No new blocks suggested."));
  assert.ok(html.includes("BR: 26,000"));
  assert.ok(html.includes("charges could not be loaded"));
});

test("without a token the report is skipped, not an error", async () => {
  const report = await loadCrawlerReport({ token: "", teamId: "team_x" });
  assert.match(crawlerReportHtml(report), /VERCEL_TOKEN/);
});
