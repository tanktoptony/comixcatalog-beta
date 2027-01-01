import { getServiceClient } from "@/lib/supabase/service";
export { isAllowed } from "./marketplaceAccessCore.js";
import { isAllowed } from "./marketplaceAccessCore.js";

export async function getMarketplaceAccess(userId) {
  const db = getServiceClient();
  const [{ data: settings, error: settingsError }, accessResult] = await Promise.all([
    db.from("marketplace_settings").select("mode").eq("id", true).maybeSingle(),
    userId ? db.from("marketplace_access").select("user_id").eq("user_id", userId).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (settingsError || accessResult.error) throw settingsError || accessResult.error;
  const mode = settings?.mode ?? "approved";
  return { mode, allowed: isAllowed({ mode, granted: Boolean(accessResult.data) }) };
}
