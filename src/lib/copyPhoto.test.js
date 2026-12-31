import test from "node:test";
import assert from "node:assert/strict";

import { PHOTO_UPLOAD_MAX_BYTES, isHeic, photoUploadProblem, serverPhotoProblem } from "./copyPhoto.js";

const MB = 1024 * 1024;

test("the browser tries any photo, big or small, and names its file type by extension when Windows gives none", () => {
  assert.equal(photoUploadProblem({ type: "image/jpeg", size: 12 * MB, name: "IMG_2041.jpg" }), null);
  assert.equal(photoUploadProblem({ type: "", size: 2 * MB, name: "cover.jfif" }), null);
  assert.equal(photoUploadProblem({ type: "", size: 2 * MB, name: "IMG_0001.HEIC" }), null);
  assert.match(photoUploadProblem({ type: "application/pdf", size: MB, name: "list.pdf" }), /isn't a photo/);
  assert.match(photoUploadProblem({ type: "image/jpeg", size: 41 * MB, name: "huge.jpg" }), /over 40 MB/);
  assert.match(photoUploadProblem(null), /Choose a photo/);
});

test("the server takes the browser's JPEG and the common picture types", () => {
  for (const type of ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/pjpeg", ""]) {
    assert.equal(serverPhotoProblem({ size: 400_000, type, name: "cover.jpg" }), null, type);
  }
});

test("the server explains a HEIC it can't open, a photo too large to send, and an odd type", () => {
  assert.equal(isHeic({ type: "", name: "IMG_1.heic" }), true);
  assert.match(serverPhotoProblem({ size: MB, type: "image/heic", name: "IMG_1.heic" }), /HEIC/);
  assert.match(serverPhotoProblem({ size: PHOTO_UPLOAD_MAX_BYTES + 1, type: "image/jpeg" }), /too large/);
  assert.match(serverPhotoProblem({ size: MB, type: "image/tiff", name: "scan.tif" }), /JPEG or PNG/);
  assert.match(serverPhotoProblem({ size: 0, type: "image/jpeg" }), /didn't come through/);
});
