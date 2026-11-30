// Browser-only: shrink a photo to a JPEG whose long edge is at most maxEdge
// before upload. Phone photos are 4-12 MB; this keeps uploads under a
// megabyte and turns HEIC (which sharp can't read) into JPEG on browsers that
// can decode it.
export async function resizeImage(file, maxEdge = 1568) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not resize image")), "image/jpeg", 0.85));
}
