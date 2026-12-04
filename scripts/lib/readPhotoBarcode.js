// Reads the barcode off a member's cover photo in Node (sharp + zxing-wasm,
// the same decoder the scanner runs in the browser).
//
// Phone photos rarely read whole on the first try: the barcode is a small
// part of the frame and the 5-digit add-on beside it is smaller still. So it
// tries the whole photo and then the lower half, each lower-left and
// lower-right corner, at 1x, 2x and 3x, grey and contrast-stretched, and
// stops at the first read that includes the add-on. On the 29 photo requests
// up to 2026-12-03 this read 10 barcodes; a single plain pass read 6.

import sharp from "sharp";
import { readBarcodes } from "zxing-wasm/reader";
import { bestBarcode } from "../../src/lib/requestBarcode.js";

const OPTIONS = {
  formats: ["UPCA", "EAN13"],
  eanAddOnSymbol: "Read",
  tryHarder: true,
  tryRotate: true,
  tryDownscale: true,
  maxNumberOfSymbols: 4,
};

function regions(width, height) {
  const lower = Math.floor(height * 0.55);
  return [
    { left: 0, top: 0, width, height },
    { left: 0, top: Math.floor(height * 0.5), width, height: height - Math.floor(height * 0.5) },
    { left: 0, top: lower, width: Math.floor(width * 0.6), height: height - lower },
    { left: Math.floor(width * 0.4), top: lower, width: width - Math.floor(width * 0.4), height: height - lower },
  ];
}

// Returns the full barcode (with its 5-digit add-on) or null.
export async function readPhotoBarcode(bytes) {
  const upright = await sharp(bytes, { failOn: "none" }).rotate().png().toBuffer();
  const { width, height } = await sharp(upright).metadata();
  if (!width || !height || width < 300) return null; // a thumbnail can't carry a readable barcode
  for (const region of regions(width, height)) {
    for (const scale of [1, 2, 3]) {
      const image = await sharp(upright).extract(region)
        .resize({ width: Math.min(4000, region.width * scale) })
        .grayscale().normalize().png().toBuffer();
      const reads = (await readBarcodes(new Uint8Array(image), OPTIONS))
        .filter((read) => read.isValid)
        .map((read) => read.text);
      const code = bestBarcode(reads);
      if (code) return code;
    }
  }
  return null;
}
