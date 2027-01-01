"use client";

// Admin-only tools page. Gated by ADMIN_ID client-side (the actual
// authority is enforced server-side in the API routes). Hidden link
// — no nav entry; admin types the URL.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { ADMIN_ID } from "@/lib/admin";
import { authedFetch } from "@/lib/apiClient";
import Link from "next/link";

export default function AdminPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [target, setTarget] = useState(null);
  const [lookupErr, setLookupErr] = useState(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState(null);
  const [listingSync, setListingSync] = useState(null);
  const [listingSyncError, setListingSyncError] = useState(null);

  useEffect(() => {
    if (loading) return;
    if (!user || user.id !== ADMIN_ID) {
      router.replace("/");
    }
  }, [user, loading, router]);

  useEffect(() => {
    if (loading || user?.id !== ADMIN_ID) return;
    authedFetch("/api/admin/listing-sync")
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Could not load listing sync status");
        setListingSync(json);
      })
      .catch((error) => setListingSyncError(error.message));
  }, [user, loading]);

  async function lookup(e) {
    e?.preventDefault();
    setLookupErr(null);
    setTarget(null);
    setMessage(null);
    if (!username.trim()) return;
    const res = await authedFetch(
      `/api/admin/toggle-pro?username=${encodeURIComponent(username.trim())}`
    );
    const json = await res.json();
    if (!res.ok) {
      setLookupErr(json.error || "Lookup failed");
      return;
    }
    setTarget(json.user);
  }

  // field is "is_pro" or "is_patron" (the Patreon badge).
  async function toggleFlag(field, nextValue) {
    if (!target) return;
    setWorking(true);
    setMessage(null);
    const res = await authedFetch("/api/admin/toggle-pro", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_username: target.username,
        [field]: nextValue,
      }),
    });
    const json = await res.json();
    setWorking(false);
    if (!res.ok) {
      setMessage({ type: "err", text: json.error || "Update failed" });
      return;
    }
    setTarget({ ...target, [field]: json.user[field] });
    const label = field === "is_pro" ? "Pro" : "Patron badge";
    setMessage({
      type: "ok",
      text: `${target.username} → ${label} is now ${json.user[field] ? "ON" : "OFF"} (was ${json[`previous_${field}`] ? "ON" : "OFF"})`,
    });
  }

  if (loading || !user || user.id !== ADMIN_ID) {
    return <main className="admin-shell"><p>Loading…</p></main>;
  }

  return (
    <main className="admin-shell">
      <header className="admin-header">
        <p className="admin-kicker">Admin Tools</p>
        <h1 className="admin-title">User management</h1>
        <p className="admin-lede">Comp, grant, or revoke Pro memberships and Patron badges by username.</p>
      </header>
      <div className="admin-actions">
        <Link className="admin-btn" href="/admin/issues">Issue desk</Link>
        <Link className="admin-btn" href="/admin/issues#marketplace">Marketplace access</Link>
        <Link className="admin-btn" href="/admin/review">Open review queue</Link>
        <Link className="admin-btn" href="/admin/reports">Open reports</Link>
        <Link className="admin-btn" href="/admin/traction">Open traction</Link>
        <Link className="admin-btn" href="/admin/orders">Orders</Link>
        <Link className="admin-btn" href="/admin/private-members">Private members</Link>
      </div>

      <section className="admin-card">
        <h2 className="admin-card-title">Listing sync</h2>
        {listingSyncError && <p className="admin-err">{listingSyncError}</p>}
        {!listingSync && !listingSyncError && <p>Loading listing sync status...</p>}
        {listingSync && (
          <div className="admin-target">
            <div className="admin-target-row"><span className="admin-target-label">Missing active listings</span><span className="admin-target-value">{listingSync.missing_count}</span></div>
            <div className="admin-target-row"><span className="admin-target-label">For sale but not linked to the catalog (can&apos;t be listed)</span><span className="admin-target-value">{listingSync.unlinked_for_sale_count ?? 0}</span></div>
            <div className="admin-target-row"><span className="admin-target-label">Unresolved failures</span><span className="admin-target-value">{listingSync.unresolved_failure_count}</span></div>
            {(listingSync.latest_failures ?? []).map((failure) => (
              <div className="admin-target-row" key={failure.id}>
                <span className="admin-target-label">{new Date(failure.created_at).toLocaleString()}</span>
                <span className="admin-target-value mono" style={{ overflowWrap: "anywhere", minWidth: 0, textAlign: "right" }}>{failure.collection_item_id}: {failure.sqlstate} {failure.error_message}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="admin-card">
        <h2 className="admin-card-title">Toggle Pro membership</h2>
        <form onSubmit={lookup} className="admin-form">
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="username (e.g. treystyles)"
            className="admin-input"
            autoComplete="off"
          />
          <button type="submit" className="admin-btn">Look up</button>
        </form>

        {lookupErr && <p className="admin-err">{lookupErr}</p>}

        {target && (
          <div className="admin-target">
            <div className="admin-target-row">
              <span className="admin-target-label">Username</span>
              <span className="admin-target-value">{target.username}</span>
            </div>
            <div className="admin-target-row">
              <span className="admin-target-label">User ID</span>
              <span className="admin-target-value mono">{target.id}</span>
            </div>
            <div className="admin-target-row">
              <span className="admin-target-label">Pro status</span>
              <span className={`admin-pill ${target.is_pro ? "on" : "off"}`}>
                {target.is_pro ? "PRO" : "FREE"}
              </span>
            </div>
            {target.is_founding_collector && (
              <div className="admin-target-row">
                <span className="admin-target-label">Founding</span>
                <span className="admin-pill founding">★ Founding</span>
              </div>
            )}
            <div className="admin-target-row">
              <span className="admin-target-label">Patron badge</span>
              <span className={`admin-pill ${target.is_patron ? "on" : "off"}`}>
                {target.is_patron ? "PATRON" : "NONE"}
              </span>
            </div>
            {target.stripe_customer_id && (
              <div className="admin-target-row">
                <span className="admin-target-label">Stripe customer</span>
                <span className="admin-target-value mono">{target.stripe_customer_id}</span>
              </div>
            )}
            <div className="admin-actions">
              <button
                type="button"
                className="admin-btn admin-btn-primary"
                disabled={working || target.is_pro}
                onClick={() => toggleFlag("is_pro", true)}
              >
                Grant Pro
              </button>
              <button
                type="button"
                className="admin-btn admin-btn-danger"
                disabled={working || !target.is_pro}
                onClick={() => toggleFlag("is_pro", false)}
              >
                Revoke Pro
              </button>
            </div>
            <div className="admin-actions">
              <button
                type="button"
                className="admin-btn admin-btn-primary"
                disabled={working || target.is_patron}
                onClick={() => toggleFlag("is_patron", true)}
              >
                Grant Patron badge
              </button>
              <button
                type="button"
                className="admin-btn admin-btn-danger"
                disabled={working || !target.is_patron}
                onClick={() => toggleFlag("is_patron", false)}
              >
                Revoke Patron badge
              </button>
            </div>
          </div>
        )}

        {message && (
          <p className={`admin-message ${message.type}`}>{message.text}</p>
        )}
      </section>

      <p className="admin-footnote">
        Pro is the in-app flag (<code>profiles.is_pro</code>). It does <strong>not</strong> create or cancel
        a Stripe subscription. For that, manage through the Stripe Dashboard.
        This tool is for comps, manual grants, and overrides.
      </p>
    </main>
  );
}
