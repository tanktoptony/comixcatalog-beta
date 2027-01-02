import { notFound } from "next/navigation";
import Link from "next/link";
import BadgeGallery from "@/components/BadgeGallery";
import { BADGE_CATALOG, badgeForDisplay } from "@/lib/badges/catalog";
import { getPublicProfile } from "@/lib/pageData";
import { getProfileBadges, loadBadgeRarity } from "@/lib/badges/server";

export async function generateMetadata({ params }) {
  const { username } = await params;
  return { title: `@${username}'s badges` };
}

export default async function BadgesPage({ params }) {
  const { username } = await params;
  const data = await getPublicProfile(username);
  if (data?.notFound || !data?.profile) notFound();
  const [earned, rarity] = await Promise.all([
    getProfileBadges(data.profile),
    loadBadgeRarity().catch(() => null),
  ]);
  const earnedIds = new Set(earned.map((badge) => badge.id));
  const visible = BADGE_CATALOG.filter((badge) => earnedIds.has(badge.id));
  const groupedMap = new Map();
  for (const badge of visible) {
    if (!groupedMap.has(badge.group)) groupedMap.set(badge.group, []);
    groupedMap.get(badge.group).push({ badge: badgeForDisplay(badge), earned: true });
  }
  const grouped = [...groupedMap.entries()];
  return (
    <main className="badges-page">
      <Link href={`/u/${encodeURIComponent(username)}`} className="badges-back">Back to @{username}</Link>
      <h1>@{username}&apos;s <span>patches</span></h1>
      <p>Embroidered badges, earned one book at a time.</p>
      <BadgeGallery groups={grouped} profileId={data.profile.id} username={username} showcase={data.profile.showcase_badges ?? []} rarity={rarity} foundingNumber={earned.find((badge) => badge.id === "founding-collector")?.foundingNumber ?? null} />
    </main>
  );
}
