"use client";

// The admin dashboard: what needs Tony today, the numbers that matter, new
// members to welcome, and a member search. Reached from "Admin" in the avatar
// menu (admin account only). Server routes are the authority; this page only
// hides itself from everyone else.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { ADMIN_ID } from "@/lib/admin";
import { authedFetch } from "@/lib/apiClient";
import MemberTable from "@/components/admin/MemberTable";

async function getJson(path) {
  const res = await authedFetch(path);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Could not load ${path}`);
  return json;
}

function Stat({ label, value, sub, href, tone }) {
  const body = <>
    <span className="admin-stat-value">{value ?? "…"}</span>
    <span className="admin-stat-label">{label}</span>
    {sub && <span className="admin-stat-sub">{sub}</span>}
  </>;
  const cls = `admin-stat${tone ? ` admin-stat-${tone}` : ""}`;
  return href ? <Link href={href} className={cls}>{body}</Link> : <div className={cls}>{body}</div>;
}

export default function AdminDashboard() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [overview, setOverview] = useState(null);
  const [issues, setIssues] = useState(null);
  const [recent, setRecent] = useState(null);
  const [sync, setSync] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const isAdmin = !loading && user?.id === ADMIN_ID;

  useEffect(() => {
    if (!loading && user?.id !== ADMIN_ID) router.replace("/");
  }, [loading, user, router]);

  useEffect(() => {
    if (!isAdmin) return;
    getJson("/api/admin/overview").then(setOverview).catch((e) => setError(e.message));
    getJson("/api/admin/issues?status=open").then((d) => setIssues(d.counts ?? {})).catch(() => setIssues({}));
    getJson("/api/admin/members?days=7").then((d) => setRecent(d.members ?? [])).catch((e) => setError(e.message));
    getJson("/api/admin/listing-sync").then(setSync).catch(() => setSync(null));
  }, [isAdmin]);

  if (!isAdmin) return <main className="admin-shell"><p>Loading…</p></main>;

  const openIssues = issues ? Object.values(issues).reduce((a, b) => a + (b || 0), 0) : null;
  const founders = overview?.founders;
  const syncProblems = sync ? (sync.missing_count || 0) + (sync.unresolved_failure_count || 0) : 0;
  const mk = overview?.marketplace;

  return (
    <main className="admin-shell admin-shell-wide">
      <header className="admin-header">
        <p className="admin-kicker">Admin</p>
        <h1 className="admin-title">Dashboard</h1>
        <p className="admin-lede">What needs you, new members, and every tool in one place.</p>
      </header>
      {error && <p className="admin-err">{error}</p>}

      <section className="admin-stats" aria-label="Needs you">
        <Stat label="Open issues" value={openIssues} sub="messages, requests, misses" href="/admin/issues" tone={openIssues ? "alert" : null} />
        <Stat label="Review queue" value={overview?.review_queue} sub="book requests" href="/admin/review" tone={overview?.review_queue ? "alert" : null} />
        <Stat label="Reports" value={overview?.open_reports} sub="open" href="/admin/reports" tone={overview?.open_reports ? "alert" : null} />
        <Stat label="Orders to watch" value={overview?.orders_to_watch} sub="paid or disputed" href="/admin/orders" tone={overview?.orders_to_watch ? "alert" : null} />
      </section>

      <section className="admin-stats" aria-label="Numbers">
        <Stat label="Founders" value={founders == null ? null : `${founders}/${overview.founders_cap}`} sub={founders == null ? null : `${Math.max(0, overview.founders_cap - founders)} to go`} href="/founding-collectors" />
        <Stat label="Members" value={overview?.members} sub="with a username" href="/admin/members" />
        <Stat label="New this week" value={overview?.new_this_week} href="/admin/members?days=7" />
        <Stat label="Marketplace" value={mk?.mode === "open" ? "Open" : mk?.mode === "approved" ? "Approved only" : null} sub={mk ? `${mk.approved ?? 0} approved members` : null} href="/admin/issues#marketplace" />
      </section>

      <section className="admin-card">
        <h2 className="admin-card-title">Find a member</h2>
        <form className="admin-form" onSubmit={(e) => { e.preventDefault(); const q = query.trim().replace(/^@/, ""); if (q) router.push(`/admin/members?q=${encodeURIComponent(q)}`); }}>
          <input className="admin-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Username" autoComplete="off" />
          <button className="admin-btn admin-btn-primary" type="submit">Search</button>
        </form>
        <p className="admin-footnote">Open a member to fix their account: founding pass, Pro, Patron badge, marketplace access, sign-in, or delete the account.</p>
      </section>

      <section className="admin-card">
        <div className="admin-card-head">
          <h2 className="admin-card-title">New this week</h2>
          <Link href="/admin/members?days=30" className="admin-link">Last 30 days</Link>
        </div>
        {!recent ? <p>Loading new members…</p> : recent.length === 0 ? <p>No new members this week.</p> : <MemberTable members={recent} />}
      </section>

      {syncProblems > 0 && (
        <section className="admin-card">
          <h2 className="admin-card-title">Listing sync needs a look</h2>
          <p>{sync.missing_count} for-sale books have no live listing and {sync.unresolved_failure_count} sync errors are unresolved.</p>
          {(sync.latest_failures ?? []).slice(0, 5).map((f) => <p className="admin-footnote mono" key={f.id}>{new Date(f.created_at).toLocaleString()}: {f.collection_item_id} {f.sqlstate} {f.error_message}</p>)}
        </section>
      )}
    </main>
  );
}
