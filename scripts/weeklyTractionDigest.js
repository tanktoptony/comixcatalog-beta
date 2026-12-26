import { createClient } from "@supabase/supabase-js";
import { pathToFileURL } from "node:url";
import { resendBatch } from "../src/lib/newsletter.js";
import { fetchAllPages } from "../src/lib/supabase/fetchAllPages.js";
import { buildSignupSources, signupSourcesHtml, sourceReportFrom } from "../src/lib/signupSources.js";
import { checkInstagramToken, instagramTokenHtml } from "../src/lib/instagramToken.js";
import { TEST_ACCOUNT_USERNAMES } from "../src/lib/traction.js";
import { youtubeDigestHtml } from "../src/lib/youtubeStats.js";
import { loadWeeklyScoreboard, releaseResultsHtml, scoreboardHtml } from "../src/lib/weeklyScoreboard.js";
import { catalogMissesHtml, loadCatalogMisses } from "../src/lib/catalogMisses.js";
import { crawlerReportHtml, loadCrawlerReport } from "../src/lib/crawlerReport.js";

export function digestHtml(report) {
  const latest = report.cohorts.at(-2) || {};
  const sources = report.sources.slice(0, 5).map((row) => `<li>${row.source}: ${row.signups}</li>`).join("");
  const stalls = report.stalls.length
    ? report.stalls.map((row) => `<li>${row.username} (${String(row.signup_date).slice(0, 10)}, ${row.source})</li>`).join("")
    : "<li>None</li>";
  return `<h1>Weekly traction</h1><p>Last week: <strong>${latest.signups || 0}</strong> signups, <strong>${latest.first_book_pct || 0}%</strong> reached 1 comic, and <strong>${latest.collection_25_pct || 0}%</strong> reached 25 comics.</p><p>North star: <strong>${report.north_star} / 100</strong></p><h2>Top sources (all time)</h2><ul>${sources || "<li>None</li>"}</ul><h2>Stalled new members</h2><ul>${stalls}</ul>`;
}

async function main() {
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) if (!process.env[name]) throw new Error(`${name} is not set`);
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const dryRun = process.argv.includes("--dry-run");
  let scoreboard = null;
  let html = "";
  try {
    scoreboard = await loadWeeklyScoreboard(client);
    html += scoreboardHtml(scoreboard.metrics, scoreboard.previous);
    html += releaseResultsHtml(scoreboard);
  } catch (error) {
    console.error(`Scoreboard skipped: ${error.message}`);
    html += "<p>The scoreboard could not be loaded this week.</p>";
  }
  const { data, error } = await client.rpc("traction_report", { p_excluded_usernames: TEST_ACCOUNT_USERNAMES });
  if (error) throw error;
  html += digestHtml(data);
  try {
    const now = Date.now();
    const signups = await fetchAllPages(() => client.from("profiles").select("id, username, created_at, signup_source, signup_medium, signup_campaign, invited_by").gte("created_at", sourceReportFrom(now)));
    html += signupSourcesHtml(buildSignupSources(signups, now));
  } catch (error) {
    console.error(`Signups by source skipped: ${error.message}`);
    html += "<p>Signups by source could not be loaded this week.</p>";
  }
  try {
    html += catalogMissesHtml(await loadCatalogMisses(client));
  } catch (error) {
    console.error(`Books we already had skipped: ${error.message}`);
    html += "<p>Book requests and import misses could not be loaded this week.</p>";
  }
  try {
    const { data: weeks, error: weeksError } = await client.from("youtube_weekly_channel_stats").select("*").order("week_start", { ascending: false }).limit(2);
    if (weeksError) throw weeksError;
    const latest = weeks?.[0];
    let topVideos = [];
    if (latest) {
      const { data: videos, error: videosError } = await client.from("youtube_weekly_video_stats").select("*").eq("week_start", latest.week_start).order("views", { ascending: false }).limit(5);
      if (videosError) throw videosError;
      topVideos = videos || [];
    }
    html += youtubeDigestHtml({ thisWeek: latest, lastWeek: weeks?.[1], topVideos });
  } catch (error) {
    console.error(`YouTube digest section skipped: ${error.message}`);
  }
  try {
    html += crawlerReportHtml(await loadCrawlerReport({ token: process.env.VERCEL_TOKEN, teamId: process.env.VERCEL_TEAM_ID }));
  } catch (error) {
    console.error(`Crawler report skipped: ${error.message}`);
    html += "<h2>Crawlers and Vercel cost</h2><p>The crawler report could not be loaded this week.</p>";
  }
  html += instagramTokenHtml(await checkInstagramToken({ token: process.env.INSTAGRAM_ACCESS_TOKEN, igUserId: process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID }));
  if (dryRun) { console.log(html); return; }
  if (scoreboard) {
    const { error: snapshotError } = await client.from("weekly_scoreboard_snapshots").upsert({ week_start: scoreboard.weekStart, metrics: scoreboard.metrics }, { onConflict: "week_start" });
    if (snapshotError) console.error(`Scoreboard snapshot not saved: ${snapshotError.message}`);
  }
  if (!process.env.REPORTS_NOTIFY_EMAIL) throw new Error("REPORTS_NOTIFY_EMAIL is not set");
  await resendBatch([{ to: process.env.REPORTS_NOTIFY_EMAIL, subject: "ComixCatalog weekly scoreboard", html }]);
  console.log(`Sent weekly scoreboard to ${process.env.REPORTS_NOTIFY_EMAIL}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error) => { console.error(error); process.exitCode = 1; });
