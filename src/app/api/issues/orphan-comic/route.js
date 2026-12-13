import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { getServiceClient } from "@/lib/supabase/service";
import { ensureOrphanComic } from "@/lib/orphanComics";

export async function POST(req) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const { id } = await req.json();
    const result = await ensureOrphanComic(getServiceClient(), id, user.id);
    if (result.error) return NextResponse.json({ error: result.error }, { status: result.status || 400 });
    return NextResponse.json({ comic_id: result.comicId });
  } catch (error) {
    console.error("POST /api/issues/orphan-comic failed:", error);
    return NextResponse.json({ error: "Could not prepare this issue" }, { status: 500 });
  }
}
