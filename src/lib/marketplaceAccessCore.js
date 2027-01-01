export function isAllowed({ mode, granted }) {
  return mode === "open" || Boolean(granted);
}
