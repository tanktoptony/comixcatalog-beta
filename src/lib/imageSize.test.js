import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { imageSize } from "./imageSize.js";

const raw = (width, height) => sharp({ create: { width, height, channels: 3, background: "#c33" } });
for (const [format, make] of [
  ["jpeg", (img) => img.jpeg()],
  ["progressive jpeg with exif", (img) => img.withMetadata({ exif: { IFD0: { Copyright: "x" } } }).jpeg({ progressive: true })],
  ["png", (img) => img.png()],
  ["lossy webp", (img) => img.webp()],
  ["lossless webp", (img) => img.webp({ lossless: true })],
]) {
  test(`reads ${format} sizes`, async () => {
    for (const [w, h] of [[120, 182], [1176, 1568], [301, 299]]) {
      assert.deepEqual(imageSize(await make(raw(w, h)).toBuffer()), { width: w, height: h });
    }
  });
}
test("anything else is unknown, not an error", () => {
  assert.equal(imageSize(Buffer.from("not an image at all, just text")), null);
  assert.equal(imageSize(Buffer.alloc(0)), null);
  assert.equal(imageSize(null), null);
  assert.equal(imageSize(Buffer.from([0xff, 0xd8, 0xff])), null);
});
