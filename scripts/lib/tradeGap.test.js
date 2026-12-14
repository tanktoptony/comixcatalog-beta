import assert from "node:assert/strict";
import test from "node:test";

import { buildTradeGap } from "./tradeGap.js";

const row = (values = {}) => ({ gcd_id: 1, title: "Example", year_start_cached: 2020, resolved_publisher_cached: "Image Comics", comicvine_volume_id: 100, us_market: true, ...values });
const tpb = (gcdId) => ({ gcd_id: gcdId, publishing_format: "trade paperback", binding: "trade paperback" });

test("queues a pinned trade with no cover, carrying its exact series", () => {
  const targets = buildTradeGap({ series: [row()], formats: [tpb(1)], coveredSeriesIds: new Set(), trustedVolumeIds: new Set([100]) });
  assert.deepEqual(targets, [{ name: "Example", publisher: "Image Comics", year: 2020, volume_id: 100, series_gcd_id: 1 }]);
});

test("leaves out covered, monthly, foreign and unpinned series", () => {
  const series = [
    row({ gcd_id: 1, comicvine_volume_id: 101 }),
    row({ gcd_id: 2, comicvine_volume_id: 102 }),
    row({ gcd_id: 3, comicvine_volume_id: 103, us_market: false }),
    row({ gcd_id: 4, comicvine_volume_id: null }),
  ];
  const formats = [tpb(1), { gcd_id: 2, publishing_format: "was ongoing series", binding: "saddle-stitched" }, tpb(3), tpb(4)];
  assert.deepEqual(buildTradeGap({ series, formats, coveredSeriesIds: new Set([1]), trustedVolumeIds: new Set([101, 102, 103]) }), []);
});

test("skips a volume pinned to more than one series, even a foreign one", () => {
  const series = [row({ gcd_id: 1, comicvine_volume_id: 500 }), row({ gcd_id: 2, comicvine_volume_id: 500, us_market: false })];
  assert.deepEqual(buildTradeGap({ series, formats: [tpb(1), tpb(2)], coveredSeriesIds: new Set(), trustedVolumeIds: new Set([500]) }), []);
});

test("orders member-owned trades first, then the most reprinted work", () => {
  const series = [
    row({ gcd_id: 1, title: "A", comicvine_volume_id: 1 }),
    row({ gcd_id: 2, title: "B", comicvine_volume_id: 2 }),
    row({ gcd_id: 3, title: "C", comicvine_volume_id: 3 }),
  ];
  const targets = buildTradeGap({
    series,
    formats: [tpb(1), tpb(2), tpb(3)],
    coveredSeriesIds: new Set(),
    trustedVolumeIds: new Set([1, 2, 3]),
    ownedSeriesIds: new Set([3]),
    priorityBySeries: new Map([[2, 40], [1, 5]]),
  });
  assert.deepEqual(targets.map((target) => target.name), ["C", "B", "A"]);
});

test("leaves out a trade pinned by anything but the trade matcher", () => {
  const targets = buildTradeGap({ series: [row()], formats: [tpb(1)], coveredSeriesIds: new Set(), trustedVolumeIds: new Set([999]) });
  assert.deepEqual(targets, []);
});
