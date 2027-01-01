// Pure helpers for the admin member tools (/admin/members). Tony, 2027-01-01:
// "manage the site easily with everything at my finger tips, including member
// fixes/on/offboarding". Reads and writes live in the API routes; the rules
// that decide what an action means live here so they can be tested.

export const MEMBER_ACTIONS = Object.freeze(["pro", "patron", "founding", "marketplace", "suspend", "delete"]);

// A Supabase ban long enough to mean "until we lift it". Restoring sends "none".
export const SUSPEND_DURATION = "876000h";

export function escapeLike(value) {
  return String(value ?? "").replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function isSuspended(authUser, now = Date.now()) {
  const until = authUser?.banned_until ? Date.parse(authUser.banned_until) : NaN;
  return Number.isFinite(until) && until > now;
}

// Email accounts need their confirmation link clicked; Google accounts arrive
// confirmed.
export function signInState(authUser, now = Date.now()) {
  if (!authUser) return { label: "No login found", tone: "bad" };
  if (isSuspended(authUser, now)) return { label: "Suspended", tone: "bad" };
  if (!authUser.email_confirmed_at) return { label: "Email not confirmed", tone: "warn" };
  if (!authUser.last_sign_in_at) return { label: "Never signed in", tone: "warn" };
  return { label: "Active", tone: "ok" };
}

export function providersOf(authUser) {
  const list = authUser?.app_metadata?.providers ?? (authUser?.app_metadata?.provider ? [authUser.app_metadata.provider] : []);
  return [...new Set(list)];
}

export function memberSummary(profile, authUser, extras = {}, now = Date.now()) {
  return {
    id: profile.id,
    username: profile.username,
    created_at: profile.created_at,
    is_public: profile.is_public !== false,
    is_founding_collector: Boolean(profile.is_founding_collector),
    is_pro: Boolean(profile.is_pro),
    is_patron: Boolean(profile.is_patron),
    signup_source: profile.signup_source ?? null,
    signup_campaign: profile.signup_campaign ?? null,
    email: authUser?.email ?? null,
    email_confirmed: Boolean(authUser?.email_confirmed_at),
    last_sign_in_at: authUser?.last_sign_in_at ?? null,
    providers: providersOf(authUser),
    suspended: isSuspended(authUser, now),
    state: signInState(authUser, now),
    marketplace_allowed: Boolean(extras.marketplaceAllowed),
    owned_count: extras.ownedCount ?? null,
  };
}

// Validates a POST body for /api/admin/members/<username>. Returns
// { action, value } or { error }.
export function parseMemberAction(body, username) {
  const action = String(body?.action ?? "");
  if (!MEMBER_ACTIONS.includes(action)) return { error: "Unknown action" };
  if (action === "founding") return { action, value: true };
  if (action === "delete") {
    const confirm = String(body?.confirm ?? "").trim().toLowerCase();
    if (!username || confirm !== String(username).toLowerCase()) return { error: "Type the member's username to confirm" };
    return { action, value: true };
  }
  if (typeof body?.value !== "boolean") return { error: "value must be true or false" };
  return { action, value: body.value };
}

// The admin account can't suspend or delete itself from here.
export function actionAllowedOn(action, targetId, adminId) {
  if (targetId === adminId && (action === "suspend" || action === "delete")) return false;
  return true;
}
