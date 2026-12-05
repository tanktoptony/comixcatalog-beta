import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

// The newest published post, for the "new on the blog" pop-up
// (BlogReturnModal). Every visitor's browser asks once per session, so this
// is cached at the edge for 5 minutes: at most one database read per 5
// minutes however many people visit.
export const revalidate = 300;

const CACHE = "public, s-maxage=300, stale-while-revalidate=3600";

export async function GET() {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
  const { data, error } = await supabase
    .from("blog_posts")
    .select("slug, title, excerpt, content, published_at")
    .eq("published", true)
    .order("published_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ post: null }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json({ post: data ?? null }, { headers: { "Cache-Control": CACHE } });
}
