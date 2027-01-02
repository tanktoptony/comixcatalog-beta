"use client";
/* eslint-disable react-hooks/set-state-in-effect */

// /admin/members: search members by username, or list everyone who joined in
// the last 7, 30 or 90 days (onboarding: who to welcome, whose login is stuck).

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { ADMIN_ID } from "@/lib/admin";
import { authedFetch } from "@/lib/apiClient";
import { Search } from "lucide-react";
import MemberTable from "@/components/admin/MemberTable";

const RANGES = [7, 30, 90];

function MembersInner() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const q = params.get("q") ?? "";
  const days = Number(params.get("days")) || 30;
  const [input, setInput] = useState(q);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const isAdmin = !loading && user?.id === ADMIN_ID;

  useEffect(() => { if (!loading && user?.id !== ADMIN_ID) router.replace("/"); }, [loading, user, router]);
  useEffect(() => { setInput(q); }, [q]);
  useEffect(() => {
    if (!isAdmin) return;
    setData(null); setError("");
    const path = q ? `/api/admin/members?q=${encodeURIComponent(q)}` : `/api/admin/members?days=${days}`;
    authedFetch(path).then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error); setData(d.members); }).catch((e) => setError(e.message));
  }, [isAdmin, q, days]);

  if (!isAdmin) return <main className="admin-shell"><p>Loading…</p></main>;

  const stuck = (data ?? []).filter((m) => m.state.tone !== "ok").length;
  return (
    <main className="admin-shell admin-shell-wide admin-dash">
      <header className="admin-dash-head">
        <div>
          <p className="admin-kicker">ComixCatalog admin</p>
          <h1 className="admin-dash-title">Members</h1>
          <p className="admin-lede">Search by username, or see who joined recently. Open a member to fix or change their account.</p>
        </div>
        <form className="admin-dash-search" role="search" onSubmit={(e) => { e.preventDefault(); const v = input.trim().replace(/^@/, ""); router.push(v ? `/admin/members?q=${encodeURIComponent(v)}` : `/admin/members?days=${days}`); }}>
          <Search size={17} aria-hidden="true" />
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Find a member by username" autoComplete="off" aria-label="Find a member by username" />
          <button type="submit">Go</button>
        </form>
      </header>
      <div className="admin-segmented admin-range" role="group" aria-label="Joined in the last">
        {RANGES.map((n) => <button key={n} type="button" className={`admin-seg${!q && days === n ? " is-on" : ""}`} aria-pressed={!q && days === n} onClick={() => router.push(`/admin/members?days=${n}`)}>Last {n} days</button>)}
      </div>
      {error && <p className="admin-err">{error}</p>}
      <section className="admin-card">
        <div className="admin-card-head">
          <h2 className="admin-card-title">{q ? `Usernames with “${q}”` : `Joined in the last ${days} days`}{data ? ` (${data.length})` : ""}</h2>
          {data && stuck > 0 && <span className="admin-state admin-state-warn">{stuck} with a login to check</span>}
        </div>
        {!data ? <p>Loading members…</p> : data.length === 0 ? <p>No members found.</p> : <MemberTable members={data} />}
      </section>
    </main>
  );
}

export default function MembersPage() {
  return <Suspense fallback={<main className="admin-shell"><p>Loading…</p></main>}><MembersInner /></Suspense>;
}
