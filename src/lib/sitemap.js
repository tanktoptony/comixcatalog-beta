// Sitemap generation shared between the index (/sitemap.xml) and the
// per-chunk files (/sitemaps/<name>.xml).
//
// Why this is not src/app/sitemap.js any more: Next's sitemap.js convention
// can emit a flat urlset or split one via generateSitemaps(), but it cannot
// emit a <sitemapindex>, and it renames the entry point to /sitemap/0.xml.
// robots.txt and Search Console already point at /sitemap.xml, so that URL
// stays the entry point and becomes the index.
//
// Why series are chunked by UUID prefix rather than by offset: a deep
// .range(40000, 40999) over series with the allowlist filter took ~3s per
// page live (2026-09-21), and 46 of those in one request is not a route
// handler. Bounding each chunk by an id range uses the primary key, so each
// of the 16 chunks is ~6k rows (98k US-market series on 2026-11-04),
// generated independently and cached for a day. Issue pages come from a list built
// nightly (sitemapIssues.js), never enumerated on request.

import { unstable_cache } from "next/cache";
import { supabaseServer } from "@/lib/supabase/server";
import { getServiceClient } from "@/lib/supabase/service";
import { US_PUBLISHER_ALLOWLIST } from "@/lib/publisher";
import ARTICLES from "@/app/reads/articles";
import { SITE_URL } from "@/lib/siteUrl";
import { PUBLISHER_BY_SLUG } from "@/lib/publisherPages";
import { creatorSlugRange, seriesGcdIdsWithKeyPages } from "@/lib/sitemapCore";
import { MEMBERSHIP_SALES_OPEN } from "@/lib/membershipSales";

export { SITE_URL };

export const SERIES_CHUNKS = "0123456789abcdef".split("");
export const CREATOR_CHUNKS = ["0-9", ..."abcdefghijklmnopqrstuvwxyz".split("")];

// Every chunk is generated at build time, so one transient Supabase error
// (seen once on series-4, 2026-09-21) would fail the whole deploy. Retry
// each page a few times before giving up.
async function withRetry(run, label, attempts = 4) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    const { data, error } = await run();
    if (!error) return data ?? [];
    lastError = error;
    console.warn(`sitemap: ${label} attempt ${i + 1} failed: ${error.message}`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  throw lastError;
}

// Same filter /api/search/series applies, so the sitemap enumerates exactly
// the series that search can surface. Nothing indexable that a visitor
// could not also find.
function allowlistedSeries(query) {
  return query
    .not("gcd_id", "is", null)
    .not("year_start_cached", "is", null)
    .or(`us_market.eq.true,and(us_market.is.null,resolved_publisher_cached.in.(${US_PUBLISHER_ALLOWLIST.map((value) => `"${value.replaceAll('"', '\\"')}"`).join(",")}))`);
}

const STATIC_ROUTES = [
  // Marketing / top-level
  { path: "", changeFrequency: "weekly", priority: 1.0 },
  { path: "/start", changeFrequency: "monthly", priority: 0.8 },
  { path: "/switch", changeFrequency: "monthly", priority: 0.8 },
  { path: "/marketplace", changeFrequency: "weekly", priority: 0.9 },
  { path: "/search", changeFrequency: "weekly", priority: 0.9 },
  { path: "/founding-collectors", changeFrequency: "monthly", priority: 0.8 },
  { path: "/newsletter", changeFrequency: "monthly", priority: 0.6 },
  ...(MEMBERSHIP_SALES_OPEN ? [{ path: "/upgrade", changeFrequency: "monthly", priority: 0.7 }] : []),
  // Content
  { path: "/blog", changeFrequency: "weekly", priority: 0.8 },
  { path: "/reads", changeFrequency: "weekly", priority: 0.6 },
  { path: "/community/guidelines", changeFrequency: "monthly", priority: 0.4 },
  // Help / trust
  { path: "/help", changeFrequency: "monthly", priority: 0.5 },
  { path: "/status", changeFrequency: "weekly", priority: 0.4 },
  { path: "/trust", changeFrequency: "monthly", priority: 0.5 },
  { path: "/seller-promise", changeFrequency: "monthly", priority: 0.5 },
  { path: "/sell", changeFrequency: "monthly", priority: 0.5 },
  { path: "/contribute/guidelines", changeFrequency: "monthly", priority: 0.4 },
  // Legal
  { path: "/privacy", changeFrequency: "yearly", priority: 0.3 },
  { path: "/terms", changeFrequency: "yearly", priority: 0.3 },
];

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toIso(value) {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

export function urlsetXml(entries) {
  const body = entries
    .map(({ url, lastModified, changeFrequency, priority }) => {
      const parts = [`<loc>${escapeXml(url)}</loc>`];
      const iso = toIso(lastModified);
      if (iso) parts.push(`<lastmod>${iso}</lastmod>`);
      if (changeFrequency) parts.push(`<changefreq>${changeFrequency}</changefreq>`);
      if (priority != null) parts.push(`<priority>${priority}</priority>`);
      return `<url>${parts.join("")}</url>`;
    })
    .join("\n");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`
  );
}

// Each file is a name, or { name, lastModified } when the date means something.
export function sitemapIndexXml(files) {
  const body = files
    .map((file) => {
      const { name, lastModified } = typeof file === "string" ? { name: file } : file;
      const iso = toIso(lastModified);
      return `<sitemap><loc>${escapeXml(`${SITE_URL}/sitemaps/${name}.xml`)}</loc>${iso ? `<lastmod>${iso}</lastmod>` : ""}</sitemap>`;
    })
    .join("\n");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`
  );
}

// Static routes plus every reading guide and published blog post.
export async function staticEntries() {
  const now = new Date();
  const entries = STATIC_ROUTES.map(({ path, changeFrequency, priority }) => ({
    url: `${SITE_URL}${path}`,
    lastModified: now,
    changeFrequency,
    priority,
  }));

  for (const slug of PUBLISHER_BY_SLUG.keys()) {
    entries.push({ url: `${SITE_URL}/publisher/${slug}`, lastModified: now, changeFrequency: "weekly", priority: 0.6 });
  }

  for (const article of ARTICLES) {
    entries.push({
      url: `${SITE_URL}/reads/${article.slug}`,
      lastModified: article.updatedAt || article.publishedAt,
      changeFrequency: "monthly",
      priority: 0.7,
    });
  }

  const posts = await withRetry(
    () =>
      supabaseServer()
        .from("blog_posts")
        .select("slug, published_at, updated_at")
        .eq("published", true)
        .order("published_at", { ascending: false })
        .limit(1000),
    "blog_posts"
  );
  for (const post of posts) {
    if (!post.slug) continue;
    entries.push({
      url: `${SITE_URL}/blog/${post.slug}`,
      lastModified: post.updated_at || post.published_at,
      changeFrequency: "monthly",
      priority: 0.7,
    });
  }

  return entries;
}

// One list shared by all 16 series files, read at most once a day. Service
// role because RLS gives the anon key no rows from gcd_issues, with no error.
const cachedKeyPageSeries = unstable_cache(
  () => seriesGcdIdsWithKeyPages(getServiceClient(), withRetry),
  ["sitemap-key-page-series-v1"],
  { revalidate: 86400 }
);

// The /keys URLs are a small extra. A failed lookup drops them from this
// file for a day; it must never cost the file its series URLs again.
async function keyPageSeries() {
  try {
    return new Set((await cachedKeyPageSeries()).map(String));
  } catch (error) {
    console.error("sitemap: key page lookup failed", error);
    return new Set();
  }
}

// One hex prefix's worth of allowlisted series, walked by keyset on id.
// PostgREST caps reads at 1000 rows silently (see
// src/lib/supabase/fetchAllPages.js), so this pages explicitly. It cannot
// reuse fetchAllPages because that one is offset-based, which is exactly
// what is slow here.
export async function seriesEntries(prefix) {
  if (!SERIES_CHUNKS.includes(prefix)) return null;
  const supabase = supabaseServer();
  const lower = `${prefix}0000000-0000-0000-0000-000000000000`;
  const upper = `${prefix}fffffff-ffff-ffff-ffff-ffffffffffff`;
  const PAGE = 1000;
  const withKeyPage = await keyPageSeries();
  const entries = [];
  let after = null;
  for (;;) {
    const cursor = after;
    const data = await withRetry(() => {
      let query = allowlistedSeries(supabase.from("series").select("id,gcd_id"))
        .gte("id", lower)
        .lte("id", upper)
        .order("id", { ascending: true })
        .limit(PAGE);
      if (cursor) query = query.gt("id", cursor);
      return query;
    }, `series-${prefix} after ${cursor ?? "start"}`);
    for (const row of data) {
      entries.push({
        url: `${SITE_URL}/series/${row.id}`,
        changeFrequency: "monthly",
        priority: 0.6,
      });
      if (withKeyPage.has(String(row.gcd_id))) {
        entries.push({
          url: `${SITE_URL}/series/${row.id}/keys`,
          changeFrequency: "monthly",
          priority: 0.6,
        });
      }
    }
    if (data.length < PAGE) break;
    after = data[data.length - 1].id;
  }
  return entries;
}

// Creator slugs are normalized ASCII. Splitting by their first character
// keeps every file safely below the 45,000-URL ceiling without aggregating
// the much larger issue_creators table just to enforce a credit threshold.
export async function creatorEntries(prefix) {
  if (!CREATOR_CHUNKS.includes(prefix)) return null;
  const supabase = supabaseServer();
  const { lower, upper } = creatorSlugRange(prefix);
  const entries = [];
  let after = null;
  for (;;) {
    const cursor = after;
    const data = await withRetry(() => {
      let query = supabase.from("creators").select("slug")
        .gte("slug", lower).order("slug", { ascending: true }).limit(1000);
      if (upper) query = query.lt("slug", upper);
      if (cursor) query = query.gt("slug", cursor);
      return query;
    }, `creators-${prefix} after ${cursor ?? "start"}`);
    for (const row of data) entries.push({ url: `${SITE_URL}/creator/${row.slug}`, changeFrequency: "monthly", priority: 0.5 });
    if (data.length < 1000) break;
    after = data.at(-1).slug;
    if (entries.length >= 45000) throw new Error(`Creator sitemap chunk ${prefix} exceeds 45,000 URLs`);
  }
  return entries;
}
