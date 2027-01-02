// Which patch the badges page puts up top. The owner sees the locked badge
// they are closest to; a visitor sees the owner's rarest patch. Pure, so the
// choice is tested once.

// progress: { [id]: { earned, progress, target } } from POST /api/badges/sync.
// catalog: display badges in catalog order (secret ones never qualify: their
// rule stays hidden).
export function nextPatch(catalog = [], progress = {}) {
  let best = null;
  for (const badge of catalog) {
    if (badge.secret || badge.group === "Founding") continue;
    const entry = progress[badge.id];
    if (!entry || entry.earned || !entry.target) continue;
    const ratio = Math.min(1, (entry.progress ?? 0) / entry.target);
    const left = Math.max(0, entry.target - (entry.progress ?? 0));
    if (!best || ratio > best.ratio || (ratio === best.ratio && ratio > 0 && left < best.left)) best = { badge, ratio, left, progress: entry };
  }
  return best;
}

// counts: { [id]: holders } from loadBadgeRarity(); earnedIds: the owner's.
export function rarestPatch(catalog = [], earnedIds = [], counts = {}) {
  const earned = new Set(earnedIds);
  let best = null;
  for (const badge of catalog) {
    if (!earned.has(badge.id) || badge.group === "Founding") continue;
    const holders = Math.max(1, Number(counts?.[badge.id]) || 0);
    if (!best || holders < best.holders) best = { badge, holders };
  }
  return best;
}
