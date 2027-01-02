import { unstable_cache } from "next/cache";
import { getServiceClient } from "@/lib/supabase/service";
import { EPISODES_FEED, SHORTS_FEED, bannerFromContent, parseYoutubeFeed } from "@/lib/homeMedia";

async function loadFeed(url, kind) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error(`YouTube feed ${response.status}`);
  return parseYoutubeFeed(await response.text(), kind);
}

// blog_posts.published_at has no time zone and is UTC.
const asUtc = (value) => (value ? (/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`) : null);

async function loadPosts() {
  const { data, error } = await getServiceClient()
    .from("blog_posts")
    .select("title, slug, excerpt, content, published_at, created_at")
    .eq("published", true)
    .order("published_at", { ascending: false, nullsFirst: false })
    .limit(3);
  if (error) throw error;
  return (data ?? []).map((p) => ({
    title: p.title,
    excerpt: p.excerpt ?? null,
    href: `/blog/${p.slug}`,
    date: asUtc(p.published_at ?? p.created_at),
    banner: bannerFromContent(p.content),
  }));
}

// Thrown when a part failed, carrying what did load: unstable_cache doesn't
// store a rejected call, so a YouTube hiccup can't hide the videos for an hour.
class PartialMedia extends Error {
  constructor(data) {
    super("home media partially failed");
    this.data = data;
  }
}

const settle = (label, promise) => promise.catch((error) => {
  console.error(`homeMedia ${label}:`, error?.message ?? error);
  return null;
});

async function computeHomeMedia() {
  const [episodes, shorts, posts] = await Promise.all([
    settle("episodes", loadFeed(EPISODES_FEED, "episode")),
    settle("shorts", loadFeed(SHORTS_FEED, "short")),
    settle("posts", loadPosts()),
  ]);
  const result = { episodes: (episodes ?? []).slice(0, 4), shorts: (shorts ?? []).slice(0, 10), posts: posts ?? [] };
  if (!episodes || !shorts || !posts) throw new PartialMedia(result);
  return result;
}

// Two YouTube requests and one small read an hour, shared by every visitor.
const cachedHomeMedia = unstable_cache(computeHomeMedia, ["home-media-v1"], { revalidate: 3600 });

export async function getHomeMedia() {
  try {
    return await cachedHomeMedia();
  } catch (error) {
    if (error?.data) return error.data;
    console.error("homeMedia failed:", error);
    return { episodes: [], shorts: [], posts: [] };
  }
}
