// Who sees a new blog post in a pop-up: someone who was here before it was
// published and comes back after (Tony, 2026-12-05). A first visit never
// gets it, a post shows once per browser, and only while it is fresh.
// Pure so it can be tested; the browser storage lives in BlogReturnModal.

// Posts published before this shipped never pop up, so older news isn't
// resurfaced the day the feature goes live.
export const RETURN_MODAL_SINCE = Date.parse("2026-12-05T23:00:00Z");
export const FRESH_DAYS = 14;

// Pages where a pop-up would get in the way of the thing the visitor came
// to do, or where the post is already on screen.
const SKIP_PREFIXES = [
  "/blog",
  "/login",
  "/signup",
  "/start",
  "/auth",
  "/checkout",
  "/orders",
  "/admin",
  "/scan",
  "/switch",
  "/request",
  "/unsubscribe",
  "/reset-password",
];

export function isQuietPath(path) {
  const p = String(path || "/");
  return SKIP_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

function time(value) {
  if (value == null || value === "") return NaN;
  const t = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
}

// The earliest sign this browser or account knew the site before `now`:
// the last visit we recorded, the first-touch attribution stamp, or when
// the account was created. Null means a first visit.
export function knownSince({ lastVisit, firstTouch, accountCreatedAt }) {
  const times = [lastVisit, firstTouch, accountCreatedAt].map(time).filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

export function shouldShowReturnPost({
  post,
  lastVisit,
  firstTouch,
  accountCreatedAt,
  seenSlug,
  path,
  now = Date.now(),
}) {
  if (!post?.slug || !post?.title) return false;
  const published = time(post.published_at);
  if (!Number.isFinite(published) || published > now) return false;
  if (published < RETURN_MODAL_SINCE) return false;
  if (now - published > FRESH_DAYS * 24 * 60 * 60 * 1000) return false;
  if (seenSlug === post.slug) return false;
  if (isQuietPath(path)) return false;
  const since = knownSince({ lastVisit, firstTouch, accountCreatedAt });
  return since != null && since < published;
}
