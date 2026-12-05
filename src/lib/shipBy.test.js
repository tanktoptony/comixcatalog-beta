import test from "node:test";
import assert from "node:assert/strict";
import { shipByAt, shipByLabel } from "./shipBy.js";

test("ship-by counts three weekdays in Chicago and ends at local day end", () => {
  const due = shipByAt("2026-12-04T18:00:00Z"); // Friday noon Chicago.
  assert.equal(due.toISOString(), "2026-12-10T05:59:59.999Z"); // Wednesday 11:59:59 PM CST.
  assert.equal(shipByLabel("2026-12-04T18:00:00Z"), "Dec 9, 2026");
});

test("ship-by handles a payment before a daylight-saving transition", () => {
  const due = shipByAt("2026-03-06T18:00:00Z"); // Friday noon Chicago.
  assert.equal(due.toISOString(), "2026-03-12T04:59:59.999Z"); // Thursday 11:59:59 PM CDT.
});
