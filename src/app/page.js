import HomeClient from "./HomeClient";
import { getExcitedPicks } from "@/lib/excitedPicksData";
import { getFeaturedSeries } from "@/lib/featuredSeriesData";
import { getHomeData } from "@/lib/homeDispatch";
import { getHeroWall } from "@/lib/heroWall";
import { getHomeMedia } from "@/lib/homeMediaData";

// The homepage is static HTML, rebuilt at most hourly. The featured
// carousel, the live catalog numbers and the Dispatch feed are rendered into
// it from cached server reads, so visitors see them on first paint instead
// of after client round trips. The interactive parts (hero search,
// auth-aware CTAs) live in HomeClient.
export const revalidate = 3600;

export default async function HomePage() {
  const [featuredResult, home, excited, media] = await Promise.all([
    getFeaturedSeries().catch((err) => {
      // Empty falls back to the carousel's own client fetch.
      console.error("homepage featured series failed:", err);
      return [];
    }),
    getHomeData(),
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
        stats={home.stats}
        dispatch={home}
        excited={excited}
        media={media}
      />
    </>
  );
}
