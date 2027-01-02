import { unstable_cache } from "next/cache";
import { getServiceClient } from "./supabase/service.js";

// The live catalog numbers in the homepage's proof strip, read on the server
// and cached for an hour so the static homepage never waits on them. (Until
// Jan 2027 this also fed the Dispatch feed, which "New from ComixCatalog"
// replaced.) A failed read returns null, is logged and is not cached, so a
// slow moment can't leave the strip on a wrong zero for an hour.

// One retry: these counts can take a few seconds and occasionally hit the
// statement timeout when the database is busy (a HEAD request reports that
// as an error with an empty message).
// `build` is a thunk: a PostgREST builder can only be awaited once.
async function count(build, retried = false) {
  const { count: n, error } = await build();
  if (error || !Number.isFinite(n)) {
    if (!retried) {
      await new Promise((r) => setTimeout(r, 1500));
      return count(build, true);
    }
    throw error?.message ? error : new Error(`count failed (${error?.code ?? "no count"})`);
  }
  return n;
}

async function loadStats(sb) {
  // Planner estimates: these tables are large and the strip shows rounded
  // "217,000+" style numbers anyway.
  const [series, issues, covers, variants] = await Promise.all([
    count(() => sb.from("series").select("id", { count: "estimated", head: true })),
    count(() => sb.from("gcd_issues").select("gcd_id", { count: "estimated", head: true })),
    count(() => sb.from("canonical_covers").select("id", { count: "estimated", head: true })),
    count(() => sb.from("cover_variants").select("id", { count: "estimated", head: true })),
  ]);
  return { series, issues, covers: covers + variants };
}

async function computeHomeStats() {
  return loadStats(getServiceClient());
}

const cachedHomeStats = unstable_cache(computeHomeStats, ["home-stats-v1"], { revalidate: 3600 });

// { series, issues, covers } | null
export async function getHomeStats() {
  try {
    return await cachedHomeStats();
  } catch (err) {
    console.error("homeStats failed:", err);
    return null;
  }
}
