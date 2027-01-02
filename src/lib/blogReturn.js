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

// blog_posts.published_at is "timestamp without time zone" holding UTC, so it
// arrives as "2027-01-01T22:29:29.124". Date.parse reads that as the
// visitor's local time, which put a new post up to eight hours in the future
// for US visitors and kept the pop-up away that long (found 2027-01-01).
const ZONELESS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

function time(value) {
  if (value == null || value === "") return NaN;
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const text = String(value).trim();
  const t = Date.parse(ZONELESS.test(text) ? `${text.replace(" ", "T")}Z` : text);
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
