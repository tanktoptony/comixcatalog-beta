"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { authedFetch } from "@/lib/apiClient";
import { useAuth } from "@/context/AuthContext";
import { NAME_MAX, PLACE_MAX, RANGE_MAX, boxTitle } from "@/lib/boxes";

const EMPTY_FORM = { name: "", range_note: "", place: "" };

function BoxForm({ initial = EMPTY_FORM, onSubmit, onCancel, submitLabel = "New box", autoFocus = false }) {
  const [form, setForm] = useState(initial);
  const nameRef = useRef(null);
  useEffect(() => { if (autoFocus) nameRef.current?.focus(); }, [autoFocus]);
  return (
    <form className="box-form" onSubmit={(event) => { event.preventDefault(); onSubmit(form); }}>
      <label>Name<input ref={nameRef} required maxLength={NAME_MAX} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <label>Range<input maxLength={RANGE_MAX} placeholder="Uncanny X-Men #281 to #350" value={form.range_note} onChange={(e) => setForm({ ...form, range_note: e.target.value })} /></label>
      <label>Where it sits<input maxLength={PLACE_MAX} placeholder="Closet, shelf 2" value={form.place} onChange={(e) => setForm({ ...form, place: e.target.value })} /></label>
      <div className="box-form-actions"><button className="box-button box-button-primary" type="submit">{submitLabel}</button>{onCancel && <button className="box-button" type="button" onClick={onCancel}>Cancel</button>}</div>
    </form>
  );
}

function SignedOut() {
  return <main className="box-page"><div className="box-panel"><h1>Your boxes</h1><p>Sign in to label and manage your longboxes.</p><Link className="box-button box-button-primary" href="/login?next=/library/boxes">Sign in</Link></div></main>;
}

function Boxes() {
  const { user, loading: authLoading } = useAuth();
  const searchParams = useSearchParams();
  const [boxes, setBoxes] = useState([]);
  const [limit, setLimit] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [newOpen, setNewOpen] = useState(searchParams.get("new") === "1");
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [selected, setSelected] = useState(new Set());

  async function loadBoxes() {
    setLoading(true);
    try {
      const response = await authedFetch("/api/boxes", { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not load boxes.");
      setBoxes(data.boxes || []); setLimit(data.limit ?? null); setError("");
    } catch (err) { setError(err.message || "Could not load boxes."); }
    finally { setLoading(false); }
  }

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (!authLoading && user) loadBoxes(); else if (!authLoading) {
    setLoading(false); } }, [authLoading, user]);
  useEffect(() => {
    if (loading || !boxes.length) return;
    const hash = window.location.hash;
    if (hash.startsWith("#box-")) {
      const id = hash.slice(1);
      document.getElementById(id)?.scrollIntoView({ block: "center" });
      window.setTimeout(() => setEditing(id.slice(4)), 0);
    }
  }, [loading, boxes.length]);

  async function createBox(form) {
    const response = await authedFetch("/api/boxes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: form.name, range_note: form.range_note, place: form.place }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not create box.");
    setBoxes((current) => [...current, data.box].sort((a, b) => a.number - b.number)); setNewOpen(false); setError("");
    window.setTimeout(() => document.getElementById(`box-${data.box.id}`)?.scrollIntoView({ block: "center" }), 0);
  }
  async function saveBox(id, form) {
    const response = await authedFetch(`/api/boxes/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: form.name, range_note: form.range_note, place: form.place }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not save box.");
    setBoxes((current) => current.map((box) => box.id === id ? { ...box, ...data.box } : box)); setEditing(null);
  }
  async function deleteBox(id) {
    const response = await authedFetch(`/api/boxes/${id}`, { method: "DELETE" });
    if (!response.ok) { const data = await response.json().catch(() => ({})); setError(data.error || "Could not delete box."); return; }
    setBoxes((current) => current.filter((box) => box.id !== id)); setDeleting(null); setSelected((current) => { const next = new Set(current); next.delete(id); return next; });
  }

  if (authLoading) return <main className="box-page"><div className="box-panel">Loading boxes...</div></main>;
  if (!user) return <SignedOut />;
  const printIds = [...selected].length ? [...selected] : boxes.map((box) => box.id);
  return (
    <main className="box-page">
      <div className="box-page-head"><div><p className="box-kicker">Collection storage</p><h1>Your boxes</h1><p>Label your real longboxes. Scan a label to see what&apos;s inside.</p></div><div className="box-head-actions"><Link className="box-button" href={`/library/boxes/print?ids=${printIds.join(",")}`}>Print labels</Link><button className="box-button box-button-primary" type="button" onClick={() => setNewOpen(true)}>New box</button></div></div>
      {limit != null && limit < 100 && <p className="box-limit">{boxes.length} of {limit} free boxes{boxes.length >= limit ? ". Collector+ and Founding Collectors get as many as they need." : ""}</p>}
      {error && <p className="box-error" role="alert">{error}</p>}
      {newOpen && <BoxForm autoFocus onSubmit={(form) => createBox(form).catch((err) => setError(err.message))} onCancel={() => setNewOpen(false)} />}
      {loading ? <div className="box-panel">Loading boxes...</div> : boxes.length === 0 ? <div className="box-empty"><div className="box-longbox" aria-hidden="true" /><h2>No boxes yet</h2><p>Give your longboxes names so every issue has a home.</p>{!newOpen && <button className="box-button box-button-primary" type="button" onClick={() => setNewOpen(true)}>New box</button>}</div> : <div className="box-grid">{boxes.map((box) => <article className="box-card" id={`box-${box.id}`} key={box.id}>
        <label className="box-print-check"><input type="checkbox" checked={selected.has(box.id)} onChange={(e) => setSelected((current) => { const next = new Set(current); if (e.target.checked) next.add(box.id); else next.delete(box.id); return next; })} /> Select label</label>
        <div className="box-number">{box.number}</div><h2>{box.name}</h2><p className="box-muted">{box.range_note || "No range set"}{box.place ? ` · ${box.place}` : ""}</p><p className="box-count">{box.count || 0} book{box.count === 1 ? "" : "s"}</p>
        {editing === box.id ? <BoxForm initial={{ name: box.name, range_note: box.range_note || "", place: box.place || "" }} submitLabel="Save" onSubmit={(form) => saveBox(box.id, form).catch((err) => setError(err.message))} onCancel={() => setEditing(null)} autoFocus /> : deleting === box.id ? <div className="box-delete-prompt"><p>Delete {boxTitle(box)}? Its books stay in your library.</p><button className="box-button box-button-danger" type="button" onClick={() => deleteBox(box.id)}>Delete</button><button className="box-button" type="button" onClick={() => setDeleting(null)}>Keep</button></div> : <div className="box-card-actions"><Link className="box-button box-button-primary" href={`/library?box=${box.id}`}>Open</Link><button className="box-button" type="button" onClick={() => setEditing(box.id)}>Edit</button><button className="box-button" type="button" onClick={() => setDeleting(box.id)}>Delete</button></div>}
      </article>)}</div>}
    </main>
  );
}

export default function BoxesPage() {
  return <Suspense fallback={null}><Boxes /></Suspense>;
}
