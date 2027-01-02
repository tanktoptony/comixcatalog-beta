"use client";
/* eslint-disable react-hooks/set-state-in-effect */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { authedFetch } from "@/lib/apiClient";
import { ADMIN_ID } from "@/lib/admin";

const TABS = [["open", "Open"], ["all", "All"], ["message", "Messages"], ["catalog_request", "Catalog requests"], ["import_misses", "Import misses"], ["cover_scan", "Cover scans"]];
const STATUSES = [["open", "Open"], ["fixed", "Fixed"], ["no_action", "No action"]];
const LABELS = { message: "Message", catalog_request: "Catalog request", import_misses: "Import misses", cover_scan: "Cover scan" };

function date(value) { return value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : ""; }
function extractedText(extracted) {
  if (!extracted || typeof extracted !== "object") return "";
  return [extracted.title, extracted.issue_number ?? extracted.issue, extracted.year].filter(Boolean).join(" #");
}

function IssueCard({ item, onSaved }) {
  const [status, setStatus] = useState(item.state?.status ?? "open");
  const [note, setNote] = useState(item.state?.note ?? "");
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    const response = await authedFetch("/api/admin/issues", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: item.kind, ref: item.ref, status, note }) });
    setSaving(false);
    if (response.ok) onSaved();
  }
  const content = item.content || {};
  return <article className="admin-card admin-issue-card">
    <div className="admin-issue-head"><span className="admin-pill off">{LABELS[item.kind]}</span><span>{date(item.created_at)}</span></div>
    <p><strong>{item.username ? <Link href={`/admin/members/${encodeURIComponent(item.username)}`}>@{item.username}</Link> : "Unknown member"}</strong></p>
    {item.kind === "message" && <><p className="admin-issue-body">{content.body}</p>{content.replied && <span className="admin-pill on">Replied</span>}{item.username && <> <Link className="admin-btn" href={`/inbox/${encodeURIComponent(item.username)}`}>Open thread</Link></>}</>}
    {item.kind === "catalog_request" && <p>{content.title}{content.issue_number ? ` #${content.issue_number}` : ""}{content.year ? ` (${content.year})` : ""}. Source: {content.source}. {content.search_term ? `Search: ${content.search_term}` : ""}</p>}
    {item.kind === "catalog_request" && content.notes && <p className="admin-issue-body">{content.notes}</p>}
    {item.kind === "import_misses" && <><p>{Object.entries(content.counts || {}).map(([key, value]) => `${key}: ${value}`).join(" · ")}</p><p className="admin-footnote">{(content.examples || []).map((x) => [x.series, x.issue && `#${x.issue}`, x.year].filter(Boolean).join(" ")).join("; ")}</p></>}
    {item.kind === "cover_scan" && <p>{content.outcome}. {extractedText(content.extracted)}</p>}
    <div className="admin-issue-controls"><div className="admin-segmented" role="group" aria-label="Status">{STATUSES.map(([value, label]) => <button key={value} type="button" className={`admin-seg${status === value ? " is-on" : ""}`} aria-pressed={status === value} onClick={() => setStatus(value)}>{label}</button>)}</div><input className="admin-input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional note" /><button className="admin-btn" disabled={saving} onClick={save}>{saving ? "Saving..." : "Save"}</button></div>
  </article>;
}

function MarketplaceCard({ refresh }) {
  const [data, setData] = useState(null); const [username, setUsername] = useState(""); const [note, setNote] = useState(""); const [error, setError] = useState("");
  async function load() { const r = await authedFetch("/api/admin/marketplace"); const d = await r.json(); if (!r.ok) throw new Error(d.error); setData(d); }
  useEffect(() => { load().catch((e) => setError(e.message)); }, []);
  useEffect(() => { if (data && window.location.hash === "#marketplace") document.getElementById("marketplace")?.scrollIntoView({ block: "start" }); }, [data]);
  async function mode(value) { if (value === data.mode) return; if (value === "open" && !window.confirm("Open buying, offers, and selling to everyone?")) return; if (value === "approved" && !window.confirm("Limit buying, offers, and selling to approved members?")) return; const r = await authedFetch("/api/admin/marketplace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: value }) }); if (r.ok) load(); else setError("Could not change the marketplace mode"); }
  async function add(event) { event.preventDefault(); const r = await authedFetch("/api/admin/marketplace/access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, note }) }); const d = await r.json(); if (!r.ok) { setError(d.error); return; } setUsername(""); setNote(""); load(); }
  async function remove(user_id, username) { if (!window.confirm(`Remove marketplace access for ${username ? `@${username}` : "this member"}?`)) return; await authedFetch("/api/admin/marketplace/access", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user_id }) }); load(); }
  return <section className="admin-card" id="marketplace"><h2 className="admin-card-title">Marketplace access</h2>{error && <p className="admin-err">{error}</p>}{!data ? <p>Loading marketplace access...</p> : <><p className="admin-field-label">Buying, offers, and selling</p><div className="admin-segmented admin-segmented-wide" role="group" aria-label="Buying, offers, and selling">{[["approved", "Approved members only"], ["open", "Open to everyone"]].map(([value, label]) => <button key={value} type="button" className={`admin-seg${data.mode === value ? " is-on" : ""}`} aria-pressed={data.mode === value} onClick={() => mode(value)}>{label}</button>)}</div><p className="admin-footnote">Existing listings stay up; take them down from <Link href="/admin/reports">/admin/reports</Link> if needed.</p><form className="admin-form" onSubmit={add}><input className="admin-input" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Exact username" required /><input className="admin-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note" /><button className="admin-btn admin-btn-primary">Approve</button></form>{data.members.length === 0 ? <p>No approved members yet.</p> : <div style={{ overflowX: "auto" }}><table className="admin-table"><thead><tr><th>Member</th><th>Granted</th><th>Note</th><th /></tr></thead><tbody>{data.members.map((member) => <tr key={member.user_id}><td>{member.username ? <Link href={`/admin/members/${encodeURIComponent(member.username)}`}>@{member.username}</Link> : member.user_id}</td><td>{date(member.granted_at)}</td><td>{member.note || ""}</td><td><button className="admin-btn admin-btn-danger" onClick={() => remove(member.user_id, member.username)}>Remove</button></td></tr>)}</tbody></table></div>}</>}</section>;
}

export default function IssuesPage() {
  const { user, loading } = useAuth(); const [filter, setFilter] = useState("open"); const [data, setData] = useState(null); const [error, setError] = useState("");
  async function load() { const r = await authedFetch(`/api/admin/issues?status=${filter}`); const d = await r.json(); if (!r.ok) throw new Error(d.error); setData(d); }
  useEffect(() => { if (!loading && user?.id === ADMIN_ID) load().catch((e) => setError(e.message)); }, [loading, user?.id, filter]);
  if (loading || !user || user.id !== ADMIN_ID) return <main className="admin-shell"><p>Loading...</p></main>;
  return <main className="admin-shell admin-shell-wide admin-dash"><header className="admin-header"><p className="admin-kicker">ComixCatalog admin</p><h1 className="admin-title">Issue desk</h1><p className="admin-lede">Member messages, catalog gaps, import misses, and failed cover scans from the last 60 days.</p></header>{error && <p className="admin-err">{error}</p>}<nav className="admin-issue-tabs">{TABS.map(([value, label]) => <button key={value} type="button" className={`admin-chip${filter === value ? " is-on" : ""}`} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}{value !== "all" && data?.counts?.[value] != null && <span className="admin-chip-count">{data.counts[value]}</span>}</button>)}</nav>{!data ? <p>Loading issues...</p> : data.items.length === 0 ? <section className="admin-card"><p>No issues in this view.</p></section> : data.items.map((item) => <IssueCard key={`${item.kind}:${item.ref}`} item={item} onSaved={() => load().catch((e) => setError(e.message))} />)}<MarketplaceCard /></main>;
}
