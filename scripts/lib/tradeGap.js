// Builds gap-trades.json: trade, hardcover and graphic-novel runs already
// pinned to their own ComicVine volume that still have no cover at all.
//
// On 2026-12-14, 4,547 US trade runs were pinned (most by
// scripts/matchTradeVolumes.js) and 3,174 of them had no cover. They sat in
// gap-pinned.json behind every other pinned series, and that lane gets about
// 18 volumes an hour, so most had never been fetched. This list feeds the
// cover-ingest "trade" lane instead.
//
// Every target carries series_gcd_id, so the ingester files covers on that
// exact series rather than resolving the pin again. A volume pinned to more
// than one series is left out: the ingester's --missing-only check is per
// volume, so the second series would never get anything from it.
//
// Only volumes scripts/matchTradeVolumes.js pinned itself are trusted
// (trade-volume-pins.json): it checks trade wording, format and issue count.
// About 110 trades were pinned some other way, some to the monthly volume
// (Mage: The Hero Defined), and the ingester's size guard only stops a volume
// more than twice the trade's size, so a short monthly's covers would land on
// the trade.

import { isCollectedEdition } from "../../src/lib/seriesFormat.js";

export function buildTradeGap({ series, formats, coveredSeriesIds, trustedVolumeIds, ownedSeriesIds = new Set(), priorityBySeries = new Map() }) {
  const formatById = new Map(formats.map((row) => [Number(row.gcd_id), row]));
  const seriesByVolume = new Map();
  for (const row of series) {
    const volume = Number(row.comicvine_volume_id);
    if (!volume) continue;
    seriesByVolume.set(volume, (seriesByVolume.get(volume) ?? 0) + 1);
  }

  const targets = [];
  for (const row of series) {
    const gcdId = Number(row.gcd_id);
    const volume = Number(row.comicvine_volume_id);
    if (!gcdId || !volume || row.us_market !== true) continue;
    if (coveredSeriesIds.has(gcdId)) continue;
    if (!trustedVolumeIds.has(volume)) continue;
    if (seriesByVolume.get(volume) > 1) continue;
    if (!isCollectedEdition(formatById.get(gcdId) ?? {})) continue;
    targets.push({
      name: row.title,
      publisher: row.resolved_publisher_cached ?? null,
      year: row.year_start_cached == null ? null : Number(row.year_start_cached),
      volume_id: volume,
      series_gcd_id: gcdId,
      owned: ownedSeriesIds.has(gcdId),
      priority: Number(priorityBySeries.get(gcdId) ?? 0),
    });
  }

  // Books members own or want first, then the most-reprinted works.
  targets.sort((a, b) => Number(b.owned) - Number(a.owned) || b.priority - a.priority || String(a.name).localeCompare(String(b.name)));
  return targets.map(({ owned, priority, ...target }) => target);
}
