"use client";

// "Add a photo of your copy" for a book the site shows with no cover. Used on
// /covers/pick, on the issue page under the cover, and in the library's copy
// editor. POST /api/covers/photo saves the photo on the member's own copy
// only; the public cover stays the sourced one.
//
// onDone(gcdIssueId, photoUrl, collectionId) once the photo is saved.

import { useEffect, useRef, useState } from "react";
import { authedFetch } from "@/lib/apiClient";
import { resizeImage } from "@/lib/resizeImage";

export default function CoverPhotoShare({ gcdIssueId, collectionId = null, showPreview = true, onDone }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function chooseFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPreview(URL.createObjectURL(file));
    setError(null);
    setBusy(true);
    try {
      const form = new FormData();
      form.append("gcd_issue_id", String(gcdIssueId));
      if (collectionId) form.append("collection_id", String(collectionId));
      form.append("image", await resizeImage(file), "cover.jpg");
      const response = await authedFetch("/api/covers/photo", { method: "POST", body: form });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not save that photo.");
      setBusy(false);
      onDone?.(gcdIssueId, body.user_cover_url ?? null, body.collection_id ?? collectionId);
    } catch (photoError) {
      setError(photoError.message);
      setBusy(false);
    }
  }

  return (
    <div className="cpick-photo-body">
      {showPreview && preview && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="cpick-photo-preview" src={preview} alt="Your photo" />
      )}
      <div className="cpick-photo-actions">
        {busy ? (
          <p className="cpick-photo-status" role="status">Saving your photo...</p>
        ) : (
          <button type="button" className="pull-action-primary" onClick={() => input.current?.click()}>
            {preview ? "Try another photo" : "Add a photo"}
          </button>
        )}
        <input ref={input} type="file" accept="image/*" hidden onChange={chooseFile} />
        {error && <p className="pull-inline-error" role="alert">{error}</p>}
      </div>
    </div>
  );
}

// The panel the issue page and library editor show: what it is, then the
// button, then a short confirmation once it's saved.
export function CoverPhotoPanel({ gcdIssueId, collectionId = null, showPreview = false, onDone, className = "" }) {
  const [saved, setSaved] = useState(false);
  if (saved) {
    return (
      <div className={`cover-share-panel is-done ${className}`} role="status">
        <p><strong>Saved.</strong> Your photo now shows on your copy in your library.</p>
      </div>
    );
  }
  return (
    <div className={`cover-share-panel ${className}`}>
      <p className="cover-share-title">No cover for this book yet</p>
      <p className="cover-share-copy">
        Add a photo of your copy and it shows on your copy in your library. Front cover, flat, straight on, no glare.
        Slabs are fine.
      </p>
      <CoverPhotoShare
        gcdIssueId={gcdIssueId}
        collectionId={collectionId}
        showPreview={showPreview}
        onDone={(id, url, copyId) => { setSaved(true); onDone?.(id, url, copyId); }}
      />
    </div>
  );
}
