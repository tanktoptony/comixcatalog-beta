// "New from ComixCatalog" on the homepage and Your shelf: the newest
// episodes and Shorts from the YouTube channel plus the newest blog posts
// (Tony, 2027-01-02: "blog posts and youtube videos need to be more up front").
// The videos come from YouTube's public feeds (no key, no quota): one feed of
// full episodes (the channel's UULF uploads list) and one of Shorts (UUSH).
// Pure parsing lives here and is tested; the cached loader is in
// homeMediaData.js.

export const YOUTUBE_CHANNEL_ID = "UCehbY1YZpygIjFgcyFfRtNg";
export const YOUTUBE_CHANNEL_URL = "https://www.youtube.com/@comixcatalog";
export const YOUTUBE_SUBSCRIBE_URL = `${YOUTUBE_CHANNEL_URL}?sub_confirmation=1`;
const FEED = "https://www.youtube.com/feeds/videos.xml?playlist_id=";
const SUFFIX = YOUTUBE_CHANNEL_ID.slice(2);
export const EPISODES_FEED = `${FEED}UULF${SUFFIX}`;
export const SHORTS_FEED = `${FEED}UUSH${SUFFIX}`;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function decodeXml(text = "") {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

const tag = (xml, name) => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? null;

// kind: "episode" | "short". Entries with no video id are dropped.
export function parseYoutubeFeed(xml = "", kind = "episode") {
  const entries = String(xml).split("<entry>").slice(1);
  return entries.map((entry) => {
    const id = tag(entry, "yt:videoId")?.trim();
    if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
    const views = Number(entry.match(/<media:statistics views="(\d+)"/)?.[1]);
    return {
      id,
      kind,
      title: decodeXml(tag(entry, "title") ?? "").trim(),
      published: tag(entry, "published")?.trim() ?? null,
      views: Number.isFinite(views) ? views : null,
      url: kind === "short" ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
      thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    };
  }).filter(Boolean);
}

// A blog post's banner: a standalone image line at the top of its content
// (the same rule as scripts/lib/blogCrossPost.js bannerUrl()).
export function bannerFromContent(content) {
  const first = String(content || "").trim().split(/\r?\n/)[0] || "";
  const m = first.trim().match(/^!\[[^\]]*\]\((https:\/\/[^)\s]+)\)$/);
  return m ? m[1] : null;
}

// View counts only once they help: a fresh upload showing "12 views" reads
// as a dead channel.
export const VIEWS_SHOWN_FROM = 250;
export function viewsLabel(views) {
  if (!Number.isFinite(views) || views < VIEWS_SHOWN_FROM) return null;
  if (views >= 1_000_000) return `${(Math.floor(views / 100_000) / 10).toLocaleString("en-US")}M views`;
  if (views >= 10_000) return `${Math.floor(views / 1000).toLocaleString("en-US")}K views`;
  if (views >= 1000) return `${(Math.floor(views / 100) / 10).toLocaleString("en-US")}K views`;
  return `${views.toLocaleString("en-US")} views`;
}
