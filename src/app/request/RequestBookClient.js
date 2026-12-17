"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { authedFetch } from "@/lib/apiClient";
import { useAuth } from "@/context/AuthContext";
import { issueNumberSuffix } from "@/lib/issueNumberLabel";
import { resizeImage } from "@/lib/resizeImage";
import { requestCheckKey } from "@/lib/requestCheck";
import { coverThumb } from "@/lib/coverThumb";

const STATUS_LABELS = {
  open: "Open",
  added: "Added",
  already_there: "Already in the catalog",
  declined: "Declined",
};

// A browser that can't decode the photo (some HEIC files) sends it as is.
async function shrinkPhoto(file) {
  try {
    return await resizeImage(file);
  } catch {
    return file;
  }
}

export default function RequestBookClient() {
  const { user, loading } = useAuth();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initial = useMemo(() => ({
    title: searchParams.get("title") || "",
    issue_number: searchParams.get("issue") || "",
    publisher: searchParams.get("publisher") || "",
    year: searchParams.get("year") || "",
    barcode: searchParams.get("barcode") || "",
    scan_id: searchParams.get("scan") || "",
    source: ["scan", "barcode", "search", "no_results"].includes(searchParams.get("from"))
      ? searchParams.get("from")
      : "direct",
    search_term: searchParams.get("q") || "",
    notes: "",
  }), [searchParams]);
  const [form, setForm] = useState(initial);
  const [photo, setPhoto] = useState(null);
  const [requests, setRequests] = useState([]);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);
  // "Is this it?": the book the catalog matched to what was typed, and the
  // words that check was for (src/lib/requestCheck.js).
  const [match, setMatch] = useState(null);
  const [checkedKey, setCheckedKey] = useState(null);

  async function loadRequests() {
    if (!user) return;
    const response = await authedFetch("/api/catalog-requests");
    const data = await response.json();
    if (response.ok) setRequests(data.requests ?? []);
  }

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    authedFetch("/api/catalog-requests")
      .then(async (response) => {
        const data = await response.json();
        if (!cancelled && response.ok) setRequests(data.requests ?? []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user]);

  function update(key, value) {
    setMatch(null);
    setForm((current) => ({ ...current, [key]: value }));
  }

  // Before a request goes in, the catalog is checked once for what was
  // typed. A match is offered and the member decides; a failed check never
  // blocks the request.
  async function submit(event) {
    event.preventDefault();
    const key = requestCheckKey(form);
    if (key !== checkedKey) {
      setCheckedKey(key);
      setBusy("checking");
      setError(null);
      try {
        const response = await authedFetch("/api/catalog-requests/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: form.title, issue_number: form.issue_number, year: form.year, publisher: form.publisher }),
        });
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.match) {
          setMatch(data.match);
          setBusy(false);
          return;
        }
      } catch {
        // Send the request as before.
      }
    }
    await sendRequest();
  }

  async function sendRequest() {
    setMatch(null);
    setBusy("sending");
    setError(null);
    const body = new FormData();
    for (const [key, value] of Object.entries(form)) body.append(key, value);
    try {
      // Phone photos run 4-12 MB, and the host refuses uploads over 4.5 MB
      // with a plain-text page before our route runs. Shrink first.
      if (photo) body.append("photo", await shrinkPhoto(photo), "photo.jpg");
      const response = await authedFetch("/api/catalog-requests", { method: "POST", body });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || (response.status === 413
          ? "That photo is too big. Try a smaller one, or send the request without it."
          : "Could not send your request. Try again in a minute."));
      }
      setSent(true);
      await loadRequests();
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setBusy(false);
    }
  }

  const currentUrl = `${pathname}${searchParams.toString() ? `?${searchParams}` : ""}`;
  const disabled = loading || !user;
  if (sent) {
    return (
      <section className="request-card request-success" role="status">
        <h2>Got it. It&apos;s in the queue.</h2>
        <div className="request-actions">
          <button
            type="button"
            className="scan-btn scan-btn-primary"
            onClick={() => {
              setSent(false);
              setPhoto(null);
              setMatch(null);
              setCheckedKey(null);
              setForm({ ...initial, title: "", issue_number: "", publisher: "", year: "", notes: "" });
            }}
          >
            Request another
          </button>
          <Link href="/scan" className="scan-btn scan-btn-secondary">Back to scan</Link>
        </div>
      </section>
    );
  }

  return (
    <>
      <form className="request-card request-form" onSubmit={submit}>
        <fieldset disabled={disabled || busy}>
          <label>
            Title
            <input required maxLength={200} value={form.title} onChange={(event) => update("title", event.target.value)} />
          </label>
          <div className="request-form-row">
            <label>
              Issue #
              <input maxLength={20} value={form.issue_number} onChange={(event) => update("issue_number", event.target.value)} />
            </label>
            <label>
              Year
              <input inputMode="numeric" maxLength={4} value={form.year} onChange={(event) => update("year", event.target.value.replace(/\D/g, ""))} />
            </label>
          </div>
          <label>
            Publisher
            <input maxLength={120} value={form.publisher} onChange={(event) => update("publisher", event.target.value)} />
          </label>
          <label>
            Notes <span>Variant, printing, anything that helps</span>
            <textarea maxLength={1000} rows={4} value={form.notes} onChange={(event) => update("notes", event.target.value)} />
          </label>
          {form.scan_id ? (
            <p className="request-photo-note">We&apos;ll attach your scan photo.</p>
          ) : (
            <label>
              Cover photo <span>Optional, JPEG, PNG, or WebP up to 8 MB</span>
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setPhoto(event.target.files?.[0] ?? null)} />
            </label>
          )}
        </fieldset>
        {error && <p className="cover-scan-error">{error}</p>}
        {user ? (
          match ? (
            <section className="request-match" role="status" aria-live="polite">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={match.cover_path ? coverThumb(match.cover_path) : "/fallback-cover.png"} alt="" />
              <div>
                <p className="scan-kicker">Is this it? It&apos;s already in the catalog</p>
                <h2>{match.label}</h2>
                <p>{[match.publisher, match.year].filter(Boolean).join(" · ")}</p>
                <div className="request-actions">
                  <Link href={`/issue/gcd-${match.gcd_issue_id}`} className="scan-btn scan-btn-primary">Yes, open it</Link>
                  <button type="button" className="scan-btn scan-btn-secondary" disabled={busy} onClick={sendRequest}>
                    No, send my request
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <button className="scan-btn scan-btn-primary" disabled={busy}>
              {busy === "checking" ? "Checking the catalog..." : busy ? "Sending..." : "Send request"}
            </button>
          )
        ) : (
          <Link href={`/login?next=${encodeURIComponent(currentUrl)}`} className="scan-btn scan-btn-primary">
            Sign in to send a request
          </Link>
        )}
      </form>

      {user && (
        <section className="request-history">
          <h2>Your requests</h2>
          {requests.length ? (
            <ul>
              {requests.map((request) => (
                <li key={request.id}>
                  <div>
                    <strong>{request.title}{issueNumberSuffix(request.issue_number)}</strong>
                    <small>{[request.publisher, request.year].filter(Boolean).join(" · ")}</small>
                  </div>
                  {(request.status === "added" || request.status === "already_there") && request.resolved_gcd_issue_id ? (
                    <Link className={`request-status is-${request.status}`} href={`/issue/gcd-${request.resolved_gcd_issue_id}`}>
                      {STATUS_LABELS[request.status]}
                    </Link>
                  ) : (
                    <span className={`request-status is-${request.status}`}>{STATUS_LABELS[request.status]}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>No requests yet.</p>
          )}
        </section>
      )}
    </>
  );
}
