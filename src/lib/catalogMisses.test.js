import assert from "node:assert/strict";
import test from "node:test";
import { buildCatalogMisses, catalogMissesHtml } from "./catalogMisses.js";

const now = Date.parse("2026-12-21T13:00:00Z");
const daysAgo = (days) => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();

const requests = [
  { user_id: "a", status: "already_there", resolved_at: daysAgo(1) },
  { user_id: "a", status: "already_there", resolved_at: daysAgo(2) },
  { user_id: "b", status: "added", resolved_at: daysAgo(3) },
  { user_id: "b", status: "already_there", resolved_at: daysAgo(9) },
  { user_id: "c", status: "open", resolved_at: null },
  { user_id: "test", status: "already_there", resolved_at: daysAgo(1) },
  { user_id: "a", status: "already_there", resolved_at: daysAgo(20) },
];
const misses = [
  { user_id: "a", series: "Gunslinger Spawn", issue: "9", outcome: "not_found", created_at: daysAgo(1) },
  { user_id: "a", series: "Gunslinger Spawn", issue: "9", outcome: "not_found", created_at: daysAgo(1) },
  { user_id: "a", series: "Gunslinger Spawn", issue: "9", outcome: "ai_suggested", created_at: daysAgo(1) },
  { user_id: "b", series: "Gunslinger Spawn", issue: "13", outcome: "not_found", created_at: daysAgo(2) },
  { user_id: "b", series: "Orcs in Space", issue: "", outcome: "not_found", created_at: daysAgo(2) },
  { user_id: "b", series: "Orcs in Space", issue: "", outcome: "not_found", created_at: daysAgo(10) },
  { user_id: "test", series: "Test Book", issue: "1", outcome: "not_found", created_at: daysAgo(1) },
];

test("counts this week's requests for books we had, and import misses once per member and book", () => {
  const report = buildCatalogMisses({ requests, misses, excludeUserIds: ["test"], now });
  assert.deepEqual(report.thisWeek, { settled: 3, alreadyThere: 2, notFound: 3, aiFound: 1, members: 2 });
  assert.deepEqual(report.lastWeek, { settled: 1, alreadyThere: 1, notFound: 1, aiFound: 0, members: 1 });
  assert.equal(report.open, 1);
  assert.deepEqual(report.topMissed, [{ title: "Gunslinger Spawn", members: 2 }]);
});

test("the email section reads plainly and escapes titles", () => {
  const tagged = ["c", "d"].map((user_id) => ({ user_id, series: "<b>X</b>", issue: "1", outcome: "not_found", created_at: daysAgo(1) }));
  const report = buildCatalogMisses({ requests, misses: [...misses, ...tagged], excludeUserIds: ["test"], now });
  const html = catalogMissesHtml(report);
  assert.match(html, /<strong>2 of 3<\/strong> book requests settled this week were books we already had \(67%\), 1 of 1 the week before\. 1 still open\./);
  assert.match(html, /couldn't place <strong>5<\/strong> books for 4 members; the AI second look found 1 of them \(1 the week before\)/);
  assert.doesNotMatch(html, /Orcs in Space/);
  assert.match(html, /couldn't import: &lt;b&gt;X&lt;\/b&gt; \(2 members\), Gunslinger Spawn \(2 members\)\./);
  assert.doesNotMatch(html, /—/);
});

test("a quiet week says so", () => {
  const html = catalogMissesHtml(buildCatalogMisses({ now }));
  assert.match(html, /No book requests were settled this week, none settled the week before\. 0 still open\./);
  assert.match(html, /placed every book it was given this week/);
});
