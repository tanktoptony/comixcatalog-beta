export function parseLibraryInput(input) {
  const raw = String(input || "").trim();
  if (!raw) return { comic_id: null, gcd_issue_id: null, libraryKey: null };
  const gcdMatch = raw.match(/^gcd-(\d+)$/i);
  if (gcdMatch) return { comic_id: null, gcd_issue_id: Number(gcdMatch[1]), libraryKey: `gcd-${gcdMatch[1]}` };
  return {
    comic_id: /^cv-\d+-.+$/i.test(raw) ? null : raw,
    gcd_issue_id: null,
    libraryKey: raw,
  };
}

export function addAliasesToIds(ids, aliases) {
  const result = new Set(ids);
  for (const [key, uuid] of aliases instanceof Map ? aliases : Object.entries(aliases || {})) {
    if (result.has(uuid)) result.add(key);
  }
  return result;
}
