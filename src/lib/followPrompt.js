// Browser-only signal used by the first-owned-book activation prompt. The
// prompt itself owns the one-time localStorage guard and presentation.
export function notifyFirstOwnedBook(userId) {
  if (typeof window === "undefined" || !userId) return;
  window.dispatchEvent(new CustomEvent("comixcatalog:first-owned-book", { detail: { userId } }));
}
