// Browser-only: save a member's photo of their own copy. Used by the
// library's copy editor (GradeEditor) and the "Add a photo of your copy"
// panel (CoverPhotoShare). The photo is shrunk to a JPEG in the browser
// first, so a phone photo of any size or resolution goes through, then
// POST /api/covers/photo re-encodes it (EXIF rotation applied, GPS and all
// other metadata dropped) and stores it on the copy.
//
// Before this the copy editor uploaded the original file straight to storage
// and refused anything over 8 MB, and every failure read "Upload failed"
// (annie, 2026-12-31: "it says photo can't be saved. I have tried different
// resolutions for the photos but still won't work").

import { authedFetch } from "./apiClient.js";
import { resizeImage } from "./resizeImage.js";
import { photoUploadProblem } from "./copyPhoto.js";

// Returns { collectionId, url }. Throws an Error whose message is meant for
// the member.
export async function uploadCopyPhoto({ file, gcdIssueId = null, collectionId = null }) {
  const problem = photoUploadProblem(file);
  if (problem) throw new Error(problem);

  let image = null;
  try {
    image = await resizeImage(file);
  } catch {
    // The browser couldn't read it (often an iPhone HEIC photo on a PC).
    // Send the original; the server opens what it can and says so if not.
    image = file;
  }

  const form = new FormData();
  if (gcdIssueId) form.append("gcd_issue_id", String(gcdIssueId));
  if (collectionId) form.append("collection_id", String(collectionId));
  form.append("image", image, image === file ? (file.name || "cover") : "cover.jpg");

  let response;
  try {
    response = await authedFetch("/api/covers/photo", { method: "POST", body: form });
  } catch {
    throw new Error("Couldn't reach ComixCatalog. Check your connection and try again.");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) throw new Error("Your sign-in ran out. Sign in again, then add the photo.");
    if (response.status === 413) throw new Error("That photo is too large to send. Try a smaller copy of it.");
    throw new Error(body?.error || `Couldn't save that photo (error ${response.status}). Try again in a minute.`);
  }
  return { collectionId: body?.collection_id ?? collectionId, url: body?.user_cover_url ?? null };
}
