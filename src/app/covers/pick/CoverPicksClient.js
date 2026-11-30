"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { authedFetch } from "@/lib/apiClient";
import { issueNumberText } from "@/lib/issueNumberLabel";
import { resizeImage } from "@/lib/resizeImage";

function bookTitle(book) {
  const number = book.issue_number ? ` #${issueNumberText(book.issue_number)}` : "";
  const year = book.series_year ? ` (${book.series_year})` : "";
  return `${book.series_title}${year}${number}`;
}

function sourceName(candidate) {
  if (candidate.source === "comicvine") return "ComicVine";
  try {
    return new URL(candidate.page_url).hostname.replace(/^www\.|^comics\.|^stores\./, "");
  } catch {
    return "Comic shop";
  }
}

function BookCard({ book, onDone }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  async function answer(candidateId) {
    setBusy(candidateId ?? "none");
    setError(null);
    try {
      const response = await authedFetch("/api/covers/pick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gcd_issue_id: book.gcd_issue_id, candidate_id: candidateId }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not save that pick.");
      onDone(book.gcd_issue_id, candidateId ? (body.added || body.alreadyCovered ? "added" : "saved") : "none");
    } catch (pickError) {
      setError(pickError.message);
      setBusy(null);
    }
  }

  return (
    <article className="cpick-book">
      <header className="cpick-book-head">
        <h2><Link href={`/issue/gcd-${book.gcd_issue_id}`}>{bookTitle(book)}</Link></h2>
        {book.publisher && <p>{book.publisher}</p>}
      </header>
      <div className="cpick-covers">
        {book.candidates.map((candidate) => (
          <button
            key={candidate.id}
            type="button"
            className="cpick-cover"
            disabled={busy != null}
            aria-busy={busy === candidate.id}
            onClick={() => answer(candidate.id)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={candidate.thumb_url} alt={`Cover choice: ${candidate.label}`} loading="lazy" />
            <span className="cpick-cover-label">
              {sourceName(candidate)}{candidate.is_variant ? ", variant" : ""}
            </span>
            <span className="cpick-cover-cta">{busy === candidate.id ? "Saving..." : "This is my cover"}</span>
          </button>
        ))}
      </div>
      <div className="cpick-book-foot">
        <button type="button" className="pull-action-secondary" disabled={busy != null} onClick={() => answer(null)}>
          {busy === "none" ? "Saving..." : "None of these"}
        </button>
        {error && <p className="pull-inline-error" role="alert">{error}</p>}
      </div>
    </article>
  );
}

function PhotoCard({ book, onDone }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);

  async function send(build) {
    setError(null);
    setBusy(true);
    try {
      const form = new FormData();
      form.append("gcd_issue_id", String(book.gcd_issue_id));
      await build(form);
      const response = await authedFetch("/api/covers/photo", { method: "POST", body: form });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not save that photo.");
      onDone(book.gcd_issue_id, body.added ? "photo" : "covered");
    } catch (photoError) {
      setError(photoError.message);
      setBusy(false);
    }
  }

  function chooseFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(file);
    });
    send(async (form) => form.append("image", await resizeImage(file), "cover.jpg"));
  }

  const savedPhoto = book.my_photo_url && !preview;
  return (
    <article className="cpick-book cpick-photo">
      <header className="cpick-book-head">
        <h2><Link href={"/issue/gcd-" + book.gcd_issue_id}>{bookTitle(book)}</Link></h2>
        {book.publisher && <p>{book.publisher}</p>}
      </header>
      <div className="cpick-photo-body">
        {(preview || book.my_photo_url) && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="cpick-photo-preview" src={preview || book.my_photo_url} alt={preview ? "Your photo" : "The photo saved on your copy"} />
        )}
        <div className="cpick-photo-actions">
          {busy ? (
            <p className="cpick-photo-status" role="status">Checking your photo...</p>
          ) : (
            <>
              {savedPhoto && (
                <button type="button" className="pull-action-primary" onClick={() => send(async (form) => form.append("use_existing", "1"))}>
                  Use this photo
                </button>
              )}
              <button type="button" className={savedPhoto ? "pull-action-secondary" : "pull-action-primary"} onClick={() => input.current?.click()}>
                {preview ? "Try another photo" : "Add a photo"}
              </button>
            </>
          )}
          <input ref={input} type="file" accept="image/*" hidden onChange={chooseFile} />
          {error && <p className="pull-inline-error" role="alert">{error}</p>}
        </div>
      </div>
    </article>
  );
}

export default function CoverPicksClient() {
  const { user, loading: authLoading } = useAuth();
  const [books, setBooks] = useState(null);
  const [photoBooks, setPhotoBooks] = useState([]);
  const [error, setError] = useState(null);
  const [done, setDone] = useState({ added: 0, none: 0, photos: 0 });

  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (authLoading || !user) return undefined;
    let active = true;
    authedFetch("/api/covers/pick")
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || "Could not load your books.");
        if (!active) return;
        setBooks(body.books ?? []);
        setPhotoBooks(body.photo_books ?? []);
      })
      .catch((loadError) => {
        if (active) setError(loadError.message);
      });
    return () => {
      active = false;
    };
  }, [authLoading, user, reload]);

  function handleDone(gcdIssueId, outcome) {
    const book = (books ?? []).find((b) => b.gcd_issue_id === gcdIssueId);
    setBooks((current) => (current ?? []).filter((b) => b.gcd_issue_id !== gcdIssueId));
    // "None of these" sends the book down to the photo section.
    if (outcome === "none" && book) {
      setPhotoBooks((current) => current.some((b) => b.gcd_issue_id === gcdIssueId)
        ? current
        : [...current, { gcd_issue_id: book.gcd_issue_id, series_title: book.series_title, series_year: book.series_year, publisher: book.publisher, issue_number: book.issue_number, my_photo_url: null }]);
    }
    setDone((current) => ({ ...current, added: current.added + (outcome === "none" ? 0 : 1), none: current.none + (outcome === "none" ? 1 : 0) }));
  }

  function handlePhoto(gcdIssueId, outcome) {
    setPhotoBooks((current) => current.filter((b) => b.gcd_issue_id !== gcdIssueId));
    if (outcome === "photo") setDone((current) => ({ ...current, photos: current.photos + 1 }));
  }

  if (authLoading) return <main className="pull-page"><div className="pull-loading">Loading...</div></main>;
  if (!user) {
    return (
      <main className="pull-page pull-auth-state">
        <span className="pull-eyebrow">Pick your covers</span>
        <h1>Which cover is yours?</h1>
        <p>Sign in to see the books in your collection that still need a cover.</p>
        <div className="pull-auth-actions">
          <Link href="/login?next=/covers/pick" className="pull-action-primary">Sign in</Link>
        </div>
      </main>
    );
  }
  if (error) {
    return <main className="pull-page"><div className="pull-error" role="alert"><p>{error}</p><button type="button" onClick={() => { setError(null); setReload((n) => n + 1); }}>Try again</button></div></main>;
  }
  if (books == null) return <main className="pull-page"><div className="pull-loading">Finding your books...</div></main>;

  const added = done.added + done.photos;
  const answered = added + done.none;
  const left = books.length + photoBooks.length;
  return (
    <main className="pull-page">
      <section className="pull-intro">
        <span className="pull-eyebrow">Pick your covers</span>
        <h1>Which cover is yours?</h1>
        <p>
          These books in your collection have no cover on ComixCatalog yet. They aren&apos;t in the database we
          usually pull covers from, so we went looking. Where we found likely matches, tap the one that matches your
          copy. Where we found nothing, a photo of your copy does the job. Either way it goes up on the site for
          everyone who owns the book.
        </p>
        {answered > 0 && (
          <p className="cpick-thanks" role="status">
            Thanks! {added > 0 ? added + (added === 1 ? " cover" : " covers") + " added. " : ""}
            {left > 0 ? left + " to go." : ""}
          </p>
        )}
      </section>
      {left === 0 ? (
        <div className="pull-panel cpick-empty">
          <p>{answered > 0 ? "That's all of them. Thank you!" : "Nothing to do right now. Every book you own has a cover."}</p>
          <Link href="/library" className="pull-action-primary">Back to your library</Link>
        </div>
      ) : (
        <>
          {books.length > 0 && (
            <div className="cpick-list">
              {books.map((book) => <BookCard key={book.gcd_issue_id} book={book} onDone={handleDone} />)}
            </div>
          )}
          {photoBooks.length > 0 && (
            <section className="cpick-photo-section" aria-labelledby="cpick-photo-title">
              <h2 id="cpick-photo-title">Add a photo of your copy</h2>
              <p>
                We couldn&apos;t find these covers anywhere. Photograph the front cover: flat, straight on, filling
                the frame, no glare. Slabs are fine. We check it&apos;s the right book, then it becomes the cover
                everyone sees.
              </p>
              <div className="cpick-list">
                {photoBooks.map((book) => <PhotoCard key={book.gcd_issue_id} book={book} onDone={handlePhoto} />)}
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
