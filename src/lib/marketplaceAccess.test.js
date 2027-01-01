import test from "node:test";
import assert from "node:assert/strict";
import { isAllowed } from "./marketplaceAccessCore.js";

test("marketplace access allows an approved member in approved mode", () => {
  assert.equal(isAllowed({ mode: "approved", granted: true }), true);
  assert.equal(isAllowed({ mode: "approved", granted: false }), false);
});

test("open mode allows everyone", () => {
  assert.equal(isAllowed({ mode: "open", granted: false }), true);
});
