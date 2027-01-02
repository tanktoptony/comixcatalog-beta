"use client";

// The /admin dashboard's look, fed by the page (live data) or by sample data.
// Order: the founders push, what needs Tony, new members, every tool.

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardCheck, Flag, Inbox, Package, Search, Store, UserPlus } from "lucide-react";
import MemberTable from "@/components/admin/MemberTable";
import { ADMIN_TOOLS } from "@/components/admin/adminTools";

function NeedCard({ href, Icon, label, value, sub }) {
  const waiting = typeof value === "number" && value > 0;
  return (
    <Link href={href} className={`admin-need${waiting ? " is-waiting" : ""}`}>
      <span className="admin-need-icon"><Icon size={20} strokeWidth={2} aria-hidden="true" /></span>
      <span className="admin-need-value">{value ?? "…"}</span>
      <span className="admin-need-label">{label}</span>
      <span className="admin-need-sub">{value === 0 ? <><CheckCircle2 size={13} aria-hidden="true" /> All clear</> : sub}</span>
    </Link>
  );
}

export default function DashboardView({ overview, openIssues, recent, sync, onSearch, error }) {
  const [query, setQuery] = useState("");
  const founders = overview?.founders;
  const cap = overview?.founders_cap ?? 100;
  const pct = founders == null ? 0 : Math.min(100, Math.round((founders / cap) * 100));
  const mk = overview?.marketplace;
  const syncProblems = sync ? (sync.missing_count || 0) + (sync.unresolved_failure_count || 0) : 0;

  return (
    <main className="admin-shell admin-shell-wide admin-dash">
      <header className="admin-dash-head">
        <div>
          <p className="admin-kicker">ComixCatalog admin</p>
          <h1 className="admin-dash-title">Dashboard</h1>
        </div>
        <form className="admin-dash-search" role="search" onSubmit={(e) => { e.preventDefault(); const q = query.trim().replace(/^@/, ""); if (q) onSearch(q); }}>
          <Search size={17} aria-hidden="true" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a member by username" autoComplete="off" aria-label="Find a member by username" />
          <button type="submit">Go</button>
        </form>
      </header>
      {error && <p className="admin-err">{error}</p>}

      <section className="admin-hero">
        <div className="admin-founders">
          <p className="admin-hero-kicker">Founding 100</p>
          <p className="admin-founders-count"><strong>{founders ?? "…"}</strong><span>/ {cap}</span></p>
          <div className="admin-progress" role="progressbar" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={founders ?? 0} aria-label="Founding passes claimed"><span style={{ width: `${pct}%` }} /></div>
          <p className="admin-founders-sub">{founders == null ? "" : founders >= cap ? "All 100 claimed. Time for the marketplace email." : `${cap - founders} passes to go`}</p>
        </div>
        <div className="admin-hero-side">
          <Link href="/admin/members?days=7" className="admin-hero-stat">
            <UserPlus size={18} aria-hidden="true" />
            <span><strong>{overview?.new_this_week ?? "…"}</strong> new this week</span>
          </Link>
          <Link href="/admin/members?days=30" className="admin-hero-stat">
            <span className="admin-hero-dot" aria-hidden="true" />
            <span><strong>{overview?.members ?? "…"}</strong> members</span>
          </Link>
          <Link href="/admin/issues#marketplace" className="admin-hero-stat">
            <Store size={18} aria-hidden="true" />
            <span>Marketplace: <strong>{mk?.mode === "open" ? "open to all" : mk?.mode === "approved" ? "approved only" : "…"}</strong>{mk ? ` · ${mk.approved ?? 0} approved` : ""}</span>
          </Link>
        </div>
      </section>

      <h2 className="admin-section-title">Needs you</h2>
      <section className="admin-needs">
        <NeedCard href="/admin/issues" Icon={Inbox} label="Open issues" value={openIssues} sub="Messages, requests, misses" />
        <NeedCard href="/admin/review" Icon={ClipboardCheck} label="Review queue" value={overview?.review_queue} sub="Book requests" />
        <NeedCard href="/admin/reports" Icon={Flag} label="Reports" value={overview?.open_reports} sub="Waiting for a look" />
        <NeedCard href="/admin/orders" Icon={Package} label="Orders" value={overview?.orders_to_watch} sub="Paid or disputed" />
      </section>

      {syncProblems > 0 && (
        <section className="admin-card admin-card-warn">
          <h2 className="admin-card-title">Listing sync needs a look</h2>
          <p>{sync.missing_count} for-sale books have no live listing and {sync.unresolved_failure_count} sync errors are unresolved.</p>
          {(sync.latest_failures ?? []).slice(0, 5).map((f) => <p className="admin-footnote mono" key={f.id}>{new Date(f.created_at).toLocaleString()}: {f.collection_item_id} {f.sqlstate} {f.error_message}</p>)}
        </section>
      )}

      <div className="admin-dash-cols">
        <section className="admin-card">
          <div className="admin-card-head">
            <h2 className="admin-card-title">New this week</h2>
            <Link href="/admin/members?days=30" className="admin-link">Last 30 days</Link>
          </div>
          {!recent ? <p className="admin-muted">Loading new members…</p> : recent.length === 0 ? <p className="admin-muted">No new members this week.</p> : <MemberTable members={recent} />}
        </section>

        <section className="admin-card">
          <h2 className="admin-card-title">Every tool</h2>
          <div className="admin-tools">
            {ADMIN_TOOLS.filter((t) => t.blurb).map(({ href, label, Icon, blurb }) => (
              <Link key={href} href={href} className="admin-tool">
                <span className="admin-tool-icon"><Icon size={18} strokeWidth={2} aria-hidden="true" /></span>
                <span><strong>{label}</strong><span>{blurb}</span></span>
              </Link>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
