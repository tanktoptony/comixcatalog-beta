"use client";

// "Add a photo of your copy" for a book the site shows with no cover. Used on
// /covers/pick, on the issue page under the cover, and in the library's copy
// editor. POST /api/covers/photo does every check (owner, still blank, daily
// limit, the cover scanner's read); this only sends the photo and reports.
//
// onDone(gcdIssueId, outcome, coverUrl): outcome is "photo" when the photo
// became the cover, "covered" when the book already had one by then.

import { useEffect, useRef, useState } from "react";
import { authedFetch } from "@/lib/apiClient";
import { resizeImage } from "@/lib/resizeImage";

export default function CoverPhotoShare({ gcdIssueId, savedPhotoUrl = null, showPreview = true, onDone }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function send(build) {
    setError(null);
    setBusy(true);
    try {
      const form = new FormData();
      form.append("gcd_issue_id", String(gcdIssueId));
      await build(form);
      const response = await authedFetch("/api/covers/photo", { method: "POST", body: form });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not save that photo.");
      setBusy(false);
      onDone?.(gcdIssueId, body.added ? "photo" : "covered", body.cover_url ?? null);
    } catch (photoError) {
      setError(photoError.message);
      setBusy(false);
    }
  }

  function chooseFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPreview(URL.createObjectURL(file));
    send(async (form) => form.append("image", await resizeImage(file), "cover.jpg"));
  }

  const useSaved = Boolean(savedPhotoUrl) && !preview;
  const shown = showPreview ? preview || savedPhotoUrl : null;
  return (
    <div className="cpick-photo-body">
      {shown && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="cpick-photo-preview" src={shown} alt={preview ? "Your photo" : "The photo saved on your copy"} />
      )}
      <div className="cpick-photo-actions">
        {busy ? (
          <p className="cpick-photo-status" role="status">Checking your photo...</p>
        ) : (
          <>
            {useSaved && (
              <button type="button" className="pull-action-primary" onClick={() => send(async (form) => form.append("use_existing", "1"))}>
                Use my photo
              </button>
            )}
            <button type="button" className={useSaved ? "pull-action-secondary" : "pull-action-primary"} onClick={() => input.current?.click()}>
              {preview ? "Try another photo" : useSaved ? "Take a new one" : "Add a photo"}
            </button>
          </>
        )}
        <input ref={input} type="file" accept="image/*" hidden onChange={chooseFile} />
        {error && <p className="pull-inline-error" role="alert">{error}</p>}
      </div>
    </div>
  );
}

// The panel the issue page and library editor show: what it is, then the
// buttons, then a thank-you once it lands.
export function CoverPhotoPanel({ gcdIssueId, savedPhotoUrl = null, showPreview = false, onDone, className = "" }) {
  const [result, setResult] = useState(null);
  if (result) {
    return (
      <div className={`cover-share-panel is-done ${className}`} role="status">
        {result === "photo"
          ? <p><strong>Thanks!</strong> Your photo is now the cover everyone sees for this book.</p>
          : <p>This book has a cover now. Reload to see it.</p>}
      </div>
    );
  }
  return (
    <div className={`cover-share-panel ${className}`}>
      <p className="cover-share-title">No cover for this book yet</p>
      <p className="cover-share-copy">
        Add a photo of your copy and it becomes the cover everyone sees. Front cover, flat, straight on, no glare. Slabs
        are fine.
      </p>
      <CoverPhotoShare
        gcdIssueId={gcdIssueId}
        savedPhotoUrl={savedPhotoUrl}
        showPreview={showPreview}
        onDone={(id, outcome, url) => { setResult(outcome); onDone?.(id, outcome, url); }}
      />
    </div>
  );
}
