import assert from "node:assert/strict";
import test from "node:test";
import { validateReturnLabel } from "./returnLabel.js";

test("return labels require matching type, magic bytes, and size", () => {
  assert.equal(validateReturnLabel({ type: "application/pdf", size: 4, bytes: Buffer.from("%PDF") }).extension, "pdf");
  assert.equal(validateReturnLabel({ type: "image/png", size: 8, bytes: Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]) }).extension, "png");
  assert.equal(validateReturnLabel({ type: "image/jpeg", size: 3, bytes: Uint8Array.from([255, 216, 255]) }).extension, "jpg");
  assert.equal(validateReturnLabel({ type: "image/png", size: 8, bytes: Buffer.from("%PDFxxxx") }), null);
  assert.equal(validateReturnLabel({ type: "image/png", size: 4 * 1024 * 1024 + 1, bytes: new Uint8Array(8) }), null);
});
