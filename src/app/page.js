import HomeClient from "./HomeClient";
import { getExcitedPicks } from "@/lib/excitedPicksData";
import { getFeaturedSeries } from "@/lib/featuredSeriesData";
import { getHomeStats } from "@/lib/homeStats";
import { getHeroWall } from "@/lib/heroWall";
import { getHomeMedia } from "@/lib/homeMediaData";

// The homepage is static HTML, rebuilt at most hourly. The hero's cover wall,
// the live catalog numbers and "New from ComixCatalog" (episodes, Shorts, the
// blog) are rendered into it from cached server reads, so visitors see them
// on first paint instead of after client round trips. The interactive parts (hero search,
// auth-aware CTAs) live in HomeClient.
export const revalidate = 3600;

export default async function HomePage() {
  const [featuredResult, stats, excited, media] = await Promise.all([
    getFeaturedSeries().catch((err) => {
      // Only feeds the hero wall now; getHeroWall copes with an empty list.
      console.error("homepage featured series failed:", err);
      return [];
    }),
    getHomeStats(),
    getExcitedPicks(),
    getHomeMedia(),
  ]);
  const heroWall = await getHeroWall(featuredResult);
  return (
    <>
      <div className="signed-in-shelf-skeleton" aria-hidden="true"><div /><div /></div>
      <HomeClient
        featured={featuredResult.slice(0, 12)}
        heroWall={heroWall}
        stats={stats}
        excited={excited}
        media={media}
      />
    </>
  );
}
