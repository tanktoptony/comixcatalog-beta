const ORPHAN_ID = /^cv-(\d+)-(.+)$/;

export function parseOrphanId(id) {
  const match = String(id ?? "").match(ORPHAN_ID);
  if (!match || !Number.isInteger(Number(match[1])) || Number(match[1]) <= 0) return null;
  const base = match[2].trim();
  if (!base || base.length > 20) return null;
  return { seriesGcdId: Number(match[1]), base };
}
