// Rules for a member's photo of their own copy, shared by the browser upload
// (src/lib/copyPhotoUpload.js) and POST /api/covers/photo. Pure, so tests can
// run them in Node.

// What the browser will try to send. The original goes up only when the
// browser can't shrink it, so this is a sanity limit, not the server's.
export const PHOTO_PICK_MAX_BYTES = 40 * 1024 * 1024;
// What the server accepts (the browser's JPEG is usually well under 1 MB;
// Vercel refuses request bodies over 4.5 MB).
export const PHOTO_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
export const PHOTO_SERVER_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);

const IMAGE_NAME = /\.(jpe?g|jfif|pjpeg|pjp|png|webp|gif|avif|heic|heif|bmp|tiff?)$/i;

export function isHeic(file) {
  return /image\/hei[cf]/i.test(file?.type ?? "") || /\.hei[cf]$/i.test(file?.name ?? "");
}

// Why the browser won't try this file, or null. A file with no type is
// judged by its name: Windows gives some photos (.jfif, .heic) none.
export function photoUploadProblem(file) {
  if (!file) return "Choose a photo first.";
  const looksLikeImage = /^image\//i.test(file.type ?? "") || IMAGE_NAME.test(file.name ?? "");
  if (!looksLikeImage) return "That file isn't a photo. Choose a JPEG or PNG picture of the cover.";
  if (file.size > PHOTO_PICK_MAX_BYTES) return "That photo is over 40 MB. Try a smaller copy of it.";
  return null;
}

// Why the server won't take this upload, or null. type is the uploaded
// part's MIME type, name its file name.
export function serverPhotoProblem({ size = 0, type = "", name = "" } = {}) {
  if (!size) return "The photo didn't come through. Try again.";
  if (isHeic({ type, name })) {
    return "That's an iPhone HEIC photo, and this browser can't convert it. Save it as a JPEG first, or add it from your phone, which converts it for you.";
  }
  if (size > PHOTO_UPLOAD_MAX_BYTES) return "That photo is too large to send. Try a smaller copy of it.";
  if (type && !PHOTO_SERVER_TYPES.has(type.toLowerCase()) && !/^image\/(x-)?(pjpeg|jfif)$/i.test(type)) {
    return "That kind of picture can't be used. Try a JPEG or PNG.";
  }
  return null;
}
