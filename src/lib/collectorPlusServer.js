import { collectorPlusLimitsOn, perksFromProfile } from "@/lib/collectorPlus";

// A member's Collector+ standing for the limit checks. While memberships
// aren't on sale no limit applies, so this skips the profiles read.
export async function loadCollectorPlus(db, user) {
  if (!collectorPlusLimitsOn()) return { perks: true, createdAt: user?.created_at ?? null };
  const { data, error } = await db
    .from("profiles")
    .select("is_pro, is_founding_collector, membership_tier, created_at")
    .eq("id", user.id)
    .maybeSingle();
  if (error) throw error;
  return {
    perks: perksFromProfile(data, user.id),
    // The sign-up time on the account, else the profile's.
    createdAt: user?.created_at ?? data?.created_at ?? null,
  };
}
