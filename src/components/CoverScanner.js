"use client";
/* eslint-disable @next/next/no-img-element */
import { useCallback, useEffect, useRef, useState } from "react";
import { resizeImage } from "@/lib/resizeImage";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLibrary } from "@/context/LibraryContext";
import { authedFetch } from "@/lib/apiClient";
import { trackEvent } from "@/lib/analytics";
import { ownedCopiesFor } from "@/lib/coverScan";
import { createScanInput, emptyScanDetails, reviewRowsToAddPayload, scanInputUsesVision, splitScanBatches } from "@/lib/scanBulk";
import { barcodeHasSupplement, combineBarcodeParts, createDuplicateDebouncer, ZXING_WASM_VERSION } from "@/lib/printings";
import { scheduleBadgeSync } from "@/lib/badges/client";
import ScanDetails from "./ScanDetails";
import { issueNumberText } from "@/lib/issueNumberLabel";
import { notifyFirstOwnedBook } from "@/lib/followPrompt";

const STORAGE_KEY = "cover-scan-stack-v1";
const CameraIcon = () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" /><circle cx="12" cy="13.5" r="3.5" /></svg>;

function requestHref(row) {
  const params = new URLSearchParams();
  params.set("from", row.source === "barcode" ? "barcode" : "scan");
  const values = {
    scan: row.scanId,
    title: row.extracted?.series_title,
    issue: row.extracted?.issue_number,
    publisher: row.extracted?.publisher,
    year: row.extracted?.cover_year,
    barcode: row.barcode,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value != null && String(value).trim()) params.set(key, String(value));
  }
  return `/request?${params.toString()}`;
}

function RequestBookLink({ row }) {
  return (
    <Link href={requestHref(row)} className="scan-btn scan-btn-secondary scan-request-link">
      Request this book
    </Link>
  );
}

// Virgin and full-art covers carry no title, so the scan reads no series
// and finds nothing. Say why, and hand the collector a search.
const NO_TITLE_TEXT = "We couldn't read a title on this cover. Virgin and full-art covers often have none, so search for the book instead.";
const readNoTitle = (extracted) => Boolean(extracted?.is_comic_cover) && !String(extracted?.series_title ?? "").trim();

function NoTitleNote({ extracted }) {
  return readNoTitle(extracted) ? <p className="scan-no-title">{NO_TITLE_TEXT}</p> : null;
}

// A scan that found nothing must never end on a bare photo.
function SingleNoMatch({ result, onPick }) {
  const [searching, setSearching] = useState(false);
  if (!result?.scan_id || result.candidates?.length) return null;
  const notInCatalog = result.outcome === "not_in_catalog";
  return (
    <div className="scan-callout">
      {!searching && <>
        {notInCatalog
          ? <>We don&apos;t have this one yet.{result.free && " It did not count against your daily scans."}</>
          : readNoTitle(result.extracted) ? NO_TITLE_TEXT : "We couldn't match this cover. Try another photo, or search for the book."}
        <div className="scan-callout-actions">
          <button type="button" className="scan-btn scan-btn-primary" onClick={() => setSearching(true)}>Search for it</button>
          {notInCatalog && <RequestBookLink row={{ source: "photo", scanId: result.scan_id, extracted: result.extracted }} />}
        </div>
      </>}
      {searching && <SearchPicker row={{ selected: null }} onClose={() => setSearching(false)} onPick={(match) => { setSearching(false); onPick(match); }} />}
    </div>
  );
}

// The scan result an issue (or one of its versions) came from.
function candidateFor(candidates, selected) {
  if (!selected) return null;
  const id = Number(selected.gcd_issue_id);
  return (candidates ?? []).find((item) => Number(item.gcd_issue_id) === id || (item.versions ?? []).some((version) => Number(version.gcd_issue_id) === id)) ?? null;
}

// Every version of the matched issue (regular, newsstand, printings, cover
// variants). The scan preselects one when the cover's clues name it.
function VersionPicker({ selected, candidate, onPick }) {
  const versions = candidate?.versions ?? [];
  if (!selected || versions.length < 2) return null;
  function choose(event) {
    const version = versions.find((item) => item.gcd_issue_id === Number(event.target.value));
    if (!version) return;
    trackEvent("scan_version_pick", { from_clue: Boolean(candidate.version_picked) });
    onPick(version.gcd_issue_id === Number(candidate.gcd_issue_id)
      ? candidate
      : { ...candidate, id: `gcd-${version.gcd_issue_id}`, gcd_issue_id: version.gcd_issue_id, version_name: version.name, version_picked: false, cover_path: version.cover_path ?? null });
  }
  return (
    <label className="scan-match-picker">
      Which version is yours?
      <select value={Number(selected.gcd_issue_id)} onChange={choose}>
        {versions.map((version) => <option key={version.gcd_issue_id} value={version.gcd_issue_id}>{version.name}</option>)}
      </select>
      {selected.version_picked && <small className="scan-version-note">Picked from clues on your cover. Change it if that&apos;s wrong.</small>}
    </label>
  );
}

async function identify(file) {
  const jpeg = await resizeImage(file); const form = new FormData(); form.append("image", jpeg, "cover.jpg");
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await authedFetch("/api/cover-scan", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.error || "Scan failed"), { data, status: response.status });
      return data;
    } catch (error) { last = error; if (!(error instanceof TypeError) || attempt) throw error; }
  }
  throw last;
}

// /api/search/comics rows use series_title / issue_number / cover_path /
// release_year. The picker read title / issueNumber / cover / year, so every
// result showed as a bare "#" and a pick saved no title (fixed 2026-11-21).
function searchMatch(item) {
  return {
    ...item,
    gcd_issue_id: Number(String(item.id).replace("gcd-", "")),
    series_title: item.series_title ?? item.title,
    issue_number: item.issue_number ?? item.issueNumber,
    cover_path: item.cover_path ?? item.cover ?? null,
    year: item.release_year ?? item.year ?? null,
  };
}

function SearchPicker({ row, onPick, onClose }) {
  const [query, setQuery] = useState([row.selected?.series_title, row.selected?.issue_number].filter(Boolean).join(" "));
  const [results, setResults] = useState([]), [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function search(e) { e.preventDefault(); setBusy(true); setError(null); try { const response = await fetch(`/api/search/comics?q=${encodeURIComponent(query)}&limit=12&offset=0`); const data = await response.json(); if (!response.ok) throw new Error(data.error || "Search is unavailable right now."); setResults((data.comics ?? []).map(searchMatch)); } catch (searchError) { setResults([]); setError(searchError.message); } finally { setBusy(false); } }
  // A searched issue gets the same version list a scan match carries.
  async function pick(match) {
    setBusy(true);
    try {
      const response = await fetch(`/api/collection/version?gcd_issue_id=${match.gcd_issue_id}`);
      const data = response.ok ? await response.json() : null;
      const versions = (data?.versions ?? []).map((version) => ({ gcd_issue_id: Number(version.gcdId), name: version.name, cover_path: version.cover ?? null }));
      onPick(versions.length > 1 ? { ...match, versions } : match);
    } catch {
      onPick(match);
    } finally { setBusy(false); }
  }
  return <div className="scan-search"><form onSubmit={search}><input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search catalog" /><button className="scan-btn scan-btn-primary">{busy ? "Searching..." : "Search"}</button><button type="button" className="scan-btn scan-btn-secondary" onClick={onClose}>Close</button></form>{error && <p className="cover-scan-error" role="alert">{error}</p>}<div className="scan-search-results">{results.filter((item) => String(item.id).startsWith("gcd-")).map((item) => <button key={item.id} type="button" disabled={busy} onClick={() => pick(item)}><img src={item.cover_path || "/fallback-cover.png"} alt="" /><span>{item.series_title} {issueNumberText(item.issue_number)}<small>{[item.publisher, item.year].filter(Boolean).join(" · ")}</small></span></button>)}</div></div>;
}

function PrintingReport({ item, scanId }) {
  const [open, setOpen] = useState(false), [kind, setKind] = useState("variant"), [name, setName] = useState(""), [upc, setUpc] = useState("");
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(null), [error, setError] = useState(null);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const response = await authedFetch("/api/cover-scan/printing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scan_id: scanId, gcd_issue_id: item.gcd_issue_id, kind, printing_name: name, upc }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not send that report.");
      setMessage(data.duplicate ? "You already reported this one." : "Thanks. We'll review it before it appears in the catalog.");
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  if (message) return <p className="scan-report-done" role="status">{message}</p>;
  if (!open) return <button type="button" className="scan-report-toggle" onClick={() => setOpen(true)}>Different cover or printing?</button>;
  return <form className="scan-report" onSubmit={submit}><label className="scan-report-field">Type<select value={kind} onChange={(e) => setKind(e.target.value)}><option value="variant">Variant cover</option><option value="newsstand">Newsstand</option><option value="reprint">Reprint or 2nd print</option><option value="other">Other</option></select></label><label className="scan-report-field">Name <span>(optional)</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Cover B, 1:25, 2nd print" maxLength={120} /></label><label className="scan-report-field">UPC <span>(optional)</span><input value={upc} onChange={(e) => setUpc(e.target.value.replace(/\D/g, ""))} inputMode="numeric" maxLength={18} /></label><div className="scan-report-actions"><button className="scan-btn scan-btn-primary" disabled={busy}>{busy ? "Sending..." : "Send for review"}</button><button type="button" className="scan-btn scan-btn-secondary" onClick={() => setOpen(false)}>Cancel</button></div>{error && <p className="cover-scan-error">{error}</p>}</form>;
}

function ReviewRow({ row, update, remove, compact = false }) {
  const [searching, setSearching] = useState(false); const selected = row.selected;
  return <article className={`scan-review-row${compact ? " is-compact" : ""}`}>
    <div className="scan-review-covers"><div>{row.photoUrl ? <img src={row.photoUrl} alt="Your scan" /> : row.source === "barcode" ? <div className="scan-photo-missing scan-barcode-card">{row.barcode}</div> : <div className="scan-photo-missing">Photo unavailable</div>}<small>{row.source === "barcode" ? "Barcode" : "Your scan"}</small></div>{selected && <div><img src={selected.cover_path || "/fallback-cover.png"} alt="Matched cover" /><small>Match</small></div>}</div>
    <div className="scan-review-body"><div className="scan-review-heading"><div><span className={`scan-state is-${row.status}`}>{searching && row.status === "no-match" ? "Search catalog" : row.status === "identifying" ? "Identifying" : row.status === "matched" ? (row.candidates?.length > 1 ? "Needs a pick" : "Matched") : row.status === "no-match" ? "No match" : "Could not scan"}</span>{selected && <h3>{selected.series_title} {issueNumberText(selected.issue_number)}</h3>}{selected?.version_name && selected.version_name !== "Regular edition" && <p className="scan-version-name">{selected.version_name}</p>}{selected && <p>{[selected.publisher, selected.year].filter(Boolean).join(" · ")}</p>}</div>{!compact && <button type="button" className="scan-remove" onClick={remove}>Remove</button>}</div>
      {row.status === "matched" && <>{row.candidates?.length > 1 ? <label className="scan-match-picker">Swap match<select value={candidateFor(row.candidates, selected)?.gcd_issue_id ?? ""} onChange={(e) => update({ selected: row.candidates.find((item) => Number(item.gcd_issue_id) === Number(e.target.value)) })}>{!selected && <option value="" disabled>Pick the issue</option>}{row.candidates.map((item) => <option key={item.gcd_issue_id} value={item.gcd_issue_id}>{item.series_title} {issueNumberText(item.issue_number)} ({item.year || "year unknown"})</option>)}</select></label> : <button type="button" className="scan-text-button" onClick={() => setSearching(true)}>Search instead</button>}
        <VersionPicker selected={selected} candidate={candidateFor(row.candidates, selected)} onPick={(next) => update({ selected: next })} /></>}
      {row.status === "no-match" && !searching && <><NoTitleNote extracted={row.extracted} /><button type="button" className="scan-text-button" onClick={() => setSearching(true)}>Search instead</button></>}
      {searching &&<SearchPicker row={row} onClose={() => setSearching(false)} onPick={(match) => { update({ status: "matched", selected: match, candidates: [...(row.candidates ?? []), match] }); setSearching(false); }} />}
      {row.status === "matched" && !compact && row.owned && <fieldset className="scan-owned-choice"><legend>Already owned</legend><label><input type="radio" checked={row.ownedChoice === "another"} onChange={() => update({ ownedChoice: "another" })} /> Add another copy</label><label><input type="radio" checked={row.ownedChoice === "skip"} onChange={() => update({ ownedChoice: "skip" })} /> Skip</label></fieldset>}
      {row.status === "matched" && !compact && <><ScanDetails value={row.details} onChange={(details) => update({ details })} /><label className="scan-wantlist"><input type="checkbox" checked={row.wantlist} onChange={(e) => update({ wantlist: e.target.checked })} /> Add to wantlist instead</label></>}
      {row.status === "no-match" && !searching && <RequestBookLink row={row} />}
      {row.error && <p className="cover-scan-error">{row.error}</p>}</div>
  </article>;
}

function SingleScan({ user, collections, loading, refreshLibrary, next }) {
  const camera = useRef(null), picker = useRef(null); const [photo, setPhoto] = useState(null), [result, setResult] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(null); const [selected, setSelected] = useState(null), [details, setDetails] = useState(emptyScanDetails), [detailsOpen, setDetailsOpen] = useState(false), [wantlist, setWantlist] = useState(false), [ownedChoice, setOwnedChoice] = useState("skip"), [added, setAdded] = useState(false);
  // A new photo starts a new book: the last match and its grade, price and
  // wantlist choice must not carry over (the stale match also rendered
  // against a cleared result and crashed the page).
  async function scan(file) { if (!file) return; setPhoto(URL.createObjectURL(file)); setBusy(true); setError(null); setResult(null); setSelected(null); setDetails(emptyScanDetails()); setDetailsOpen(false); setWantlist(false); setOwnedChoice("skip"); setAdded(false); try { const data = await identify(file); setResult(data); setSelected(data.candidates?.[0] ?? null); } catch (e) { setError(e.message); setResult(e.data ?? null); } finally { setBusy(false); } }
  const alreadyOwned = selected && ownedCopiesFor(collections, selected.gcd_issue_id).length > 0;
  async function add() { const row = { id: "single", status: "matched", scanId: result.scan_id, selected, details, wantlist, owned: alreadyOwned, ownedChoice }; const items = reviewRowsToAddPayload([row]); if (!items.length) return; const wasEmpty = !loading && !collections.some((item) => item.status === "owned" || item.status === "for_sale"); const response = await authedFetch("/api/cover-scan/collection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }) }); const data = await response.json(); if (!response.ok) { setError(data.error); return; } await refreshLibrary({ background: true }); if (wasEmpty && items.some((item) => item.status === "owned") && data.added?.length) notifyFirstOwnedBook(user.id); setAdded(true); }
  const choose = (e) => { const file = e.target.files?.[0]; e.target.value = ""; scan(file); };
  return <div className="cover-scanner"><div className={`scan-capture${photo ? " has-photo" : ""}`}>{photo ? <figure className="scan-photo"><img src={photo} alt="Your scan" />{busy && <span className="scan-sweep" />}</figure> : <div className="scan-capture-empty"><span className="scan-capture-icon"><CameraIcon /></span><p className="scan-capture-title">Snap the front cover</p></div>}<div className="scan-capture-actions">{user ? <><button className="scan-btn scan-btn-primary" disabled={busy} onClick={() => camera.current?.click()}><CameraIcon />Take a photo</button><button className="scan-btn scan-btn-secondary" disabled={busy} onClick={() => picker.current?.click()}>Choose a photo</button><input ref={camera} hidden type="file" accept="image/*" capture="environment" onChange={choose} /><input ref={picker} hidden type="file" accept="image/*" onChange={choose} /></> : <Link href={`/signup?next=${next}`} className="scan-btn scan-btn-primary">Sign up to scan</Link>}</div></div>{error && <div className="scan-callout scan-callout-error">{error}</div>}{!selected && <SingleNoMatch key={result?.scan_id ?? "none"} result={result} onPick={(match) => { setResult((current) => ({ ...current, candidates: [match] })); setSelected(match); }} />}{selected && <section className="scan-single-match"><h2>Best match</h2><ReviewRow compact row={{ status: "matched", selected, candidates: result?.candidates, photoUrl: photo }} update={(patch) => patch.selected && setSelected(patch.selected)} />{alreadyOwned && !wantlist && <fieldset className="scan-owned-choice"><legend>Already owned</legend><label><input type="radio" checked={ownedChoice === "another"} onChange={() => setOwnedChoice("another")} /> Add another copy</label><label><input type="radio" checked={ownedChoice === "skip"} onChange={() => setOwnedChoice("skip")} /> Skip</label></fieldset>}<ScanDetails value={details} onChange={setDetails} collapsed={!detailsOpen} onOpen={() => setDetailsOpen(true)} /><label className="scan-wantlist"><input type="checkbox" checked={wantlist} onChange={(e) => setWantlist(e.target.checked)} /> Add to wantlist instead</label><button className="scan-btn scan-btn-primary scan-single-add" onClick={add} disabled={added || (alreadyOwned && !wantlist && ownedChoice === "skip")}>{added ? "Added" : wantlist ? "Add to wantlist" : "Add"}</button><PrintingReport item={selected} scanId={result?.scan_id} /></section>}{result?.quota && <p className="scan-quota">{result.quota.remaining} scans left today</p>}</div>;
}

function BulkScan({ user, collections, loading, refreshLibrary }) {
  const camera = useRef(null), picker = useRef(null), rowsRef = useRef([]), active = useRef(0); const [rows, setRows] = useState([]), [quota, setQuota] = useState(null), [message, setMessage] = useState(null), [adding, setAdding] = useState(false), [resume, setResume] = useState(null), [addedIds, setAddedIds] = useState([]); rowsRef.current = rows;
  const save = useCallback((nextRows) => { try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextRows.map(({ photoUrl, file, ...row }) => row))); } catch (error) { console.warn("Could not save cover scan session", error); } }, []);
  const changeRows = useCallback((fn) => setRows((current) => { const next = fn(current); save(next); return next; }), [save]);
  const processRow = useCallback(async (row) => { try { const data = await identify(row.file); setQuota(data.quota); if (data.quota?.remaining === 0) setMessage("You have used today's cover scans. New photos will not be queued until the daily reset."); const selected = data.candidates?.[0] ?? null; const owned = selected ? ownedCopiesFor(collections, selected.gcd_issue_id).length > 0 : false; changeRows((all) => all.map((item) => item.id === row.id ? { ...item, file: null, scanId: data.scan_id, status: selected ? "matched" : "no-match", candidates: data.candidates ?? [], selected, extracted: data.extracted, owned, ownedChoice: owned ? "skip" : "another" } : item)); } catch (error) { if (error.status === 429) { setQuota(error.data?.quota ?? { remaining: 0 }); setMessage(error.message); } changeRows((all) => all.map((item) => item.id === row.id ? { ...item, file: null, status: "error", error: error.message } : item)); } finally { active.current -= 1; } }, [changeRows, collections]);
  const pump = useCallback(() => { if (quota?.remaining === 0) return; while (active.current < 3) { const row = rowsRef.current.find((item) => scanInputUsesVision(item) && item.status === "queued" && !item.started); if (!row) break; row.started = true; active.current += 1; processRow(row); } }, [processRow, quota?.remaining]);
  useEffect(() => { pump(); }, [rows, pump]);
  useEffect(() => {
    let cancelled = false;
    authedFetch("/api/cover-scan").then(async (response) => {
      const data = await response.json();
      if (!cancelled && response.ok) setQuota(data.quota);
    }).catch((error) => console.warn("Could not load cover scan quota", error));
    return () => { cancelled = true; };
  }, []);
  useEffect(() => { try { const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "[]"); if (saved.length) setResume(saved.map((row) => row.status === "queued" || row.status === "identifying" ? { ...row, status: "error", error: "This photo had not finished uploading. Scan it again." } : row)); } catch (error) { console.warn("Could not resume cover scan session", error); } }, []);
  // Callers copy the FileList before clearing the input: clearing empties the
  // live list in place, which silently dropped every "Scan next cover" photo.
  function addFiles(files, reopen = false) { if (quota?.remaining === 0) { setMessage("No scans left today. Your current stack is safe here."); return; } const additions = [...files].filter((file) => file.type.startsWith("image/")).map((file) => createScanInput({ source: "photo", file, photoUrl: URL.createObjectURL(file) })); if (!additions.length) return; changeRows((current) => [...current, ...additions]); if (reopen) camera.current?.click(); }
  async function addAll() { const payload = reviewRowsToAddPayload(rows); if (!payload.length) return; const wasEmpty = !loading && !collections.some((item) => item.status === "owned" || item.status === "for_sale"); setAdding(true); setMessage(null); let added = [], skipped = []; try { for (const items of splitScanBatches(payload)) { const response = await authedFetch("/api/cover-scan/collection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error); added = [...added, ...(data.added ?? [])]; skipped = [...skipped, ...(data.skipped ?? [])]; } await refreshLibrary({ background: true }); if (wasEmpty && payload.some((item) => item.status === "owned") && added.length) notifyFirstOwnedBook(user.id); scheduleBadgeSync(); trackEvent("scan_bulk_added", { count: added.length }); sessionStorage.removeItem(STORAGE_KEY); setRows([]); setAddedIds(added.map((item) => item.collection_id)); setMessage(`Added ${added.length}. ${skipped.length} skipped.`); } catch (error) { setMessage(error.message); } finally { setAdding(false); } }
  const count = reviewRowsToAddPayload(rows).length;
  return <div className="scan-bulk">{resume && !rows.length && <div className="scan-resume"><strong>Resume your stack ({resume.length} books)</strong><button className="scan-btn scan-btn-primary" onClick={() => { setRows(resume); setResume(null); }}>Resume</button><button className="scan-btn scan-btn-secondary" onClick={() => { sessionStorage.removeItem(STORAGE_KEY); setResume(null); }}>Discard</button></div>}<div className="scan-bulk-capture"><button className="scan-btn scan-btn-primary" onClick={() => camera.current?.click()} disabled={quota?.remaining === 0}><CameraIcon />Scan next cover</button><button className="scan-btn scan-btn-secondary" onClick={() => picker.current?.click()} disabled={quota?.remaining === 0}>Choose photos</button><input ref={camera} hidden type="file" accept="image/*" capture="environment" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; addFiles(files, true); }} /><input ref={picker} hidden multiple type="file" accept="image/*" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} /><p>{quota ? `${quota.remaining} scans left today` : "Up to 3 covers identify at once"}</p></div>{message && <div className="scan-callout" role="status">{message} {message.startsWith("Added") && <Link href={`/library?added=${encodeURIComponent(addedIds.join(","))}`}>View just-added books</Link>}</div>}{rows.length > 0 && <div className="scan-queue-strip">{rows.map((row, index) => <div key={row.id} className={`is-${row.status}`}>{row.photoUrl ? <img src={row.photoUrl} alt="" /> : <span>#{index + 1}</span>}<small>{row.status === "queued" ? "Identifying" : row.status === "matched" ? (row.candidates?.length > 1 ? "Needs a pick" : "Matched") : "No match"}</small></div>)}</div>}<section className="scan-review-list">{rows.map((row) => <ReviewRow key={row.id} row={{ ...row, status: row.status === "queued" ? "identifying" : row.status }} update={(patch) => changeRows((all) => all.map((item) => item.id === row.id ? { ...item, ...patch, owned: patch.selected ? ownedCopiesFor(collections, patch.selected.gcd_issue_id).length > 0 : item.owned } : item))} remove={() => changeRows((all) => all.filter((item) => item.id !== row.id))} />)}</section>{rows.length > 0 && <div className="scan-bulk-submit"><button className="scan-btn scan-btn-primary" disabled={!count || adding} onClick={addAll}>{adding ? "Adding..." : `Add ${count} ${count === 1 ? "book" : "books"}`}</button></div>}</div>;
}

function BarcodeScan({ user, collections, loading, refreshLibrary, onPhoto }) {
  const video = useRef(null), stream = useRef(null), decoderControls = useRef(null), photoPicker = useRef(null), photoRow = useRef(null);
  const readWindow = useRef({ values: [], timer: null });
  const duplicate = useRef(createDuplicateDebouncer(3000));
  const [stack, setStack] = useState(false), [rows, setRows] = useState([]), [cameraState, setCameraState] = useState("starting");
  const [message, setMessage] = useState(null), [adding, setAdding] = useState(false), [addedIds, setAddedIds] = useState([]);

  const stopCamera = useCallback(() => {
    decoderControls.current?.stop?.(); decoderControls.current = null;
    stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const changeRow = useCallback((id, patch) => {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row));
  }, []);

  const handleRead = useCallback(async (values) => {
    const upc = combineBarcodeParts(values);
    if (!upc || duplicate.current(upc)) return;
    navigator.vibrate?.(45);
    const id = crypto.randomUUID();
    const input = { ...createScanInput({ source: "barcode", barcode: upc }), id };
    setRows((current) => stack ? [...current, input] : [input]);
    try {
      const response = await authedFetch("/api/printings/barcode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ upc }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not check that barcode.");
      trackEvent("scan_barcode_read", { matched: data.matched, addon: barcodeHasSupplement([upc]) });
      // The main code alone is shared by every issue of a run, so its list
      // is the whole run, newest first. Picking the top one guessed the
      // wrong issue; the collector picks unless only one book has it.
      const candidates = data.candidates ?? [];
      const selected = barcodeHasSupplement([upc]) || candidates.length === 1 ? candidates[0] ?? null : null;
      const owned = selected ? ownedCopiesFor(collections, selected.gcd_issue_id).length > 0 : false;
      changeRow(id, { status: candidates.length ? "matched" : "no-match", candidates, selected, owned, ownedChoice: owned ? "skip" : "another" });
      if (!data.matched) setMessage("We don't have that barcode yet. Snap the cover instead.");
      else if (!selected) setMessage("Got the main barcode but not the small 5-digit code beside it. Pick the issue below, or scan again with both in the frame.");
      if (!stack) stopCamera();
    } catch (error) {
      changeRow(id, { status: "error", error: error.message });
    }
  }, [changeRow, collections, stack, stopCamera]);

  // The add-on often decodes a few frames after the main code, so a window
  // without it waits once more before settling for the main code alone.
  const queueRead = useCallback((values) => {
    readWindow.current.values.push(...values);
    if (readWindow.current.timer) return;
    const flush = (extended) => {
      const pending = readWindow.current.values;
      if (!extended && !barcodeHasSupplement(pending)) {
        readWindow.current.timer = setTimeout(() => flush(true), 1500);
        return;
      }
      readWindow.current = { values: [], timer: null };
      handleRead(pending);
    };
    readWindow.current.timer = setTimeout(() => flush(false), 1000);
  }, [handleRead]);

  useEffect(() => {
    let cancelled = false;
    async function start() {
      stopCamera(); setCameraState("starting"); setMessage(null);
      if (!navigator.mediaDevices?.getUserMedia) { setCameraState("unavailable"); return; }
      try {
        // A higher resolution keeps the add-on's thin bars readable.
        const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        if (cancelled) { media.getTracks().forEach((track) => track.stop()); return; }
        stream.current = media; video.current.srcObject = media; await video.current.play(); setCameraState("ready");
        // zxing-wasm (ZXing's C++ reader) on every browser. The built-in
        // BarcodeDetector has no add-on format, and @zxing/library 0.21
        // decoded the add-on and then dropped its digits, so neither could
        // ever name the exact issue. This one returns the EAN-13 form with
        // the add-on joined on, including an add-on printed higher than the
        // main code. The .wasm is served from /public, pinned to the package.
        const { prepareZXingModule, readBarcodes } = await import("zxing-wasm/reader");
        prepareZXingModule({ overrides: { locateFile: (path, prefix) => path.endsWith(".wasm") ? `/zxing-reader-${ZXING_WASM_VERSION}.wasm` : prefix + path } });
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { willReadFrequently: true });
        let timer = null, stopped = false;
        const detect = async () => {
          const frame = video.current;
          if (cancelled || stopped || !frame) return;
          if (frame.videoWidth) {
            canvas.width = frame.videoWidth; canvas.height = frame.videoHeight;
            context.drawImage(frame, 0, 0);
            try {
              const found = await readBarcodes(context.getImageData(0, 0, canvas.width, canvas.height), { formats: ["UPCA", "EAN13"], eanAddOnSymbol: "Read", tryHarder: true, maxNumberOfSymbols: 1 });
              if (found.length) queueRead(found.map((item) => item.text));
            } catch (error) { console.warn("Barcode detection failed", error); }
          }
          if (!cancelled && !stopped) timer = setTimeout(detect, 150);
        };
        decoderControls.current = { stop: () => { stopped = true; clearTimeout(timer); } };
        detect();
      } catch (error) {
        if (error.name === "NotAllowedError" || error.name === "SecurityError") setCameraState("denied");
        else setCameraState("unavailable");
      }
    }
    start();
    return () => {
      cancelled = true; stopCamera();
      clearTimeout(readWindow.current.timer); readWindow.current = { values: [], timer: null };
    };
  }, [queueRead, stopCamera]);

  async function scanUnknownCover(file) {
    const id = photoRow.current; photoRow.current = null;
    if (!id || !file) return;
    const photoUrl = URL.createObjectURL(file);
    changeRow(id, { source: "photo", file, photoUrl, status: "identifying", error: null });
    setMessage(null);
    try {
      const data = await identify(file); const selected = data.candidates?.[0] ?? null;
      const owned = selected ? ownedCopiesFor(collections, selected.gcd_issue_id).length > 0 : false;
      changeRow(id, { file: null, scanId: data.scan_id, status: selected ? "matched" : "no-match", candidates: data.candidates ?? [], selected, extracted: data.extracted, owned, ownedChoice: owned ? "skip" : "another" });
    } catch (error) { changeRow(id, { file: null, status: "error", error: error.message }); }
  }

  function snapUnknownCover(id) {
    photoRow.current = id; photoPicker.current?.click();
  }

  async function addAll() {
    const payload = reviewRowsToAddPayload(rows); if (!payload.length) return;
    const wasEmpty = !loading && !collections.some((item) => item.status === "owned" || item.status === "for_sale");
    setAdding(true); setMessage(null); let added = [], skipped = [];
    try {
      for (const items of splitScanBatches(payload)) {
        const response = await authedFetch("/api/cover-scan/collection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error);
        added = [...added, ...(data.added ?? [])]; skipped = [...skipped, ...(data.skipped ?? [])];
      }
      await refreshLibrary({ background: true }); if (wasEmpty && payload.some((item) => item.status === "owned") && added.length) notifyFirstOwnedBook(user.id); setRows([]); setAddedIds(added.map((item) => item.collection_id));
      setMessage(`Added ${added.length}. ${skipped.length} skipped.`);
    } catch (error) { setMessage(error.message); } finally { setAdding(false); }
  }
  const count = reviewRowsToAddPayload(rows).length;
  const cameraProblem = cameraState === "denied" ? "Camera access was denied. Allow camera access in your browser settings, or use a photo scan." : cameraState === "unavailable" ? "No camera is available here. You can still scan or choose a cover photo." : null;
  return <div className="scan-barcode"><input ref={photoPicker} hidden type="file" accept="image/*" capture="environment" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; scanUnknownCover(file); }} /><div className="scan-barcode-flow" role="group" aria-label="Barcode scan flow"><button className={!stack ? "is-active" : ""} onClick={() => setStack(false)}>One book</button><button className={stack ? "is-active" : ""} onClick={() => setStack(true)}>Keep scanning</button></div><div className="scan-viewfinder"><video ref={video} muted playsInline aria-label="Live barcode camera" /><div className="scan-frame" aria-hidden="true" /><p>{cameraState === "starting" ? "Starting camera..." : "Line up the UPC and the small 5-digit block"}</p></div>{cameraProblem && <div className="scan-callout scan-callout-error">{cameraProblem}</div>}<p className="scan-barcode-note">Barcode reads skip cover recognition and do not use your daily scan limit.</p>{message && <div className="scan-callout" role="status">{message} {message.startsWith("Added") && <Link href={`/library?added=${encodeURIComponent(addedIds.join(","))}`}>View just-added books</Link>}</div>} {cameraProblem && <button className="scan-btn scan-btn-secondary scan-photo-fallback" type="button" onClick={() => onPhoto(stack ? "bulk" : "single")}>Use a photo instead</button>} {rows.length > 0 && <div className="scan-queue-strip">{rows.map((row) => <div key={row.id} className={`is-${row.status}`}><span className="scan-barcode-tile">{row.barcode.slice(-5)}</span><small>{row.status === "identifying" ? "Checking" : row.status === "matched" ? (row.selected ? "Matched" : "Needs a pick") : "No match"}</small></div>)}</div>}<section className="scan-review-list">{rows.map((row) => <div key={row.id}><ReviewRow row={row} update={(patch) => changeRow(row.id, { ...patch, owned: patch.selected ? ownedCopiesFor(collections, patch.selected.gcd_issue_id).length > 0 : row.owned })} remove={() => setRows((current) => current.filter((item) => item.id !== row.id))} />{row.source === "barcode" && row.status === "no-match" && <button className="scan-btn scan-btn-secondary scan-photo-fallback" type="button" onClick={() => snapUnknownCover(row.id)}>Snap the cover instead</button>}</div>)}</section>{rows.length > 0 && <div className="scan-bulk-submit"><button className="scan-btn scan-btn-primary" disabled={!count || adding} onClick={addAll}>{adding ? "Adding..." : `Add ${count} ${count === 1 ? "book" : "books"}`}</button></div>}</div>;
}

export default function CoverScanner() { const { user } = useAuth(); const { collections, loading, refreshLibrary } = useLibrary(); const next = encodeURIComponent(usePathname() || "/scan"); const [mode, setMode] = useState("single"); return <div><div className="scan-mode-tabs" role="tablist"><button className={mode === "single" ? "is-active" : ""} onClick={() => setMode("single")}>Single scan</button><button className={mode === "bulk" ? "is-active" : ""} onClick={() => { setMode("bulk"); trackEvent("scan_bulk_started"); }}>Scan a stack</button><button className={mode === "barcode" ? "is-active" : ""} onClick={() => setMode("barcode")}>Barcode</button></div>{mode === "single" ? <SingleScan user={user} collections={collections} loading={loading} refreshLibrary={refreshLibrary} next={next} /> : mode === "bulk" ? (user ? <BulkScan user={user} collections={collections} loading={loading} refreshLibrary={refreshLibrary} /> : <div className="scan-capture"><Link href={`/signup?next=${next}`} className="scan-btn scan-btn-primary">Sign up to scan a stack</Link></div>) : user ? <BarcodeScan user={user} collections={collections} loading={loading} refreshLibrary={refreshLibrary} onPhoto={setMode} /> : <div className="scan-capture"><Link href={`/signup?next=${next}`} className="scan-btn scan-btn-primary">Sign up to scan barcodes</Link></div>}</div>; }
