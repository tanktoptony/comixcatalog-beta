"use client";
/* eslint-disable react-hooks/set-state-in-effect */

// /admin/members/<username>: one member, every fix in one place. Founding
// pass, Pro, Patron badge and marketplace access are switches; sign-in can be
// suspended and restored; deleting the account needs the username typed.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { ADMIN_ID } from "@/lib/admin";
import { authedFetch } from "@/lib/apiClient";
import { MemberAvatar, shortDate } from "@/components/admin/MemberTable";

function when(value) {
  return value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never";
}

function Switch({ label, help, on, busy, onChange, disabled }) {
  return (
    <div className="admin-switch-row">
      <div><strong>{label}</strong>{help && <p className="admin-footnote">{help}</p>}</div>
      <div className="admin-segmented" role="group" aria-label={label}>
        <button type="button" className={`admin-seg${on ? " is-on" : ""}`} aria-pressed={on} disabled={busy || disabled || on} onClick={() => onChange(true)}>On</button>
        <button type="button" className={`admin-seg${!on ? " is-on" : ""}`} aria-pressed={!on} disabled={busy || disabled || !on} onClick={() => onChange(false)}>Off</button>
      </div>
    </div>
  );
}

export default function AdminMemberPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const { username } = useParams();
  const name = decodeURIComponent(String(username ?? ""));
  const [member, setMember] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [confirmText, setConfirmText] = useState("");
  const isAdmin = !loading && user?.id === ADMIN_ID;

  useEffect(() => { if (!loading && user?.id !== ADMIN_ID) router.replace("/"); }, [loading, user, router]);

  const load = useCallback(async () => {
    const r = await authedFetch(`/api/admin/members/${encodeURIComponent(name)}`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Could not load that member");
    setMember(d.member);
  }, [name]);

  useEffect(() => { if (isAdmin) load().catch((e) => setError(e.message)); }, [isAdmin, load]);

  async function act(action, value, extra = {}) {
    setBusy(true); setMessage(null);
    const r = await authedFetch(`/api/admin/members/${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, value, ...extra }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMessage({ type: "err", text: d.error || "That didn't work" }); return; }
    setMessage({ type: "ok", text: d.message || "Saved" });
    if (d.deleted) { setMember(null); setError(""); return; }
    load().catch((e) => setError(e.message));
  }

  if (!isAdmin) return <main className="admin-shell"><p>Loading…</p></main>;

  if (message?.type === "ok" && !member && !error) {
    return <main className="admin-shell"><p className="admin-message ok">{message.text}</p><Link className="admin-btn" href="/admin/members">Back to members</Link></main>;
  }

  return (
    <main className="admin-shell admin-shell-wide admin-dash">
      <p className="admin-crumb"><Link href="/admin/members">← Members</Link></p>
      {error && <p className="admin-err">{error}</p>}
      {!member && !error && <p>Loading @{name}…</p>}
      {member && <>
        <header className="admin-member-hero">
          <MemberAvatar username={member.username} size="lg" />
          <div className="admin-member-hero-main">
            <h1 className="admin-dash-title">@{member.username}</h1>
            <div className="admin-member-flags">
              <span className={`admin-state admin-state-${member.state.tone}`}>{member.state.label}</span>
              {member.is_founding_collector && <span className="admin-pill founding">Founder</span>}
              {member.is_pro && <span className="admin-pill on">Pro</span>}
              {member.is_patron && <span className="admin-pill on">Patron</span>}
              {member.marketplace_allowed && <span className="admin-pill on">Marketplace</span>}
            </div>
            <p className="admin-lede">Joined {shortDate(member.created_at)} · last sign-in {when(member.last_sign_in_at)}</p>
          </div>
          <div className="admin-actions">
            <Link className="admin-btn" href={`/u/${encodeURIComponent(member.username)}`}>Profile</Link>
            <Link className="admin-btn" href={`/inbox/${encodeURIComponent(member.username)}`}>Message</Link>
          </div>
        </header>

        {message && <p className={`admin-message ${message.type}`}>{message.text}</p>}

        <div className="admin-member-grid">
          <section className="admin-card">
            <h2 className="admin-card-title">Account</h2>
            <div className="admin-target">
              <div className="admin-target-row"><span className="admin-target-label">Email</span><span className="admin-target-value">{member.email ?? "none"}</span></div>
              <div className="admin-target-row"><span className="admin-target-label">Email confirmed</span><span className="admin-target-value">{member.email_confirmed_at ? when(member.email_confirmed_at) : "not yet"}</span></div>
              <div className="admin-target-row"><span className="admin-target-label">Signs in with</span><span className="admin-target-value">{member.providers.join(", ") || "unknown"}</span></div>
              <div className="admin-target-row"><span className="admin-target-label">Came from</span><span className="admin-target-value">{[member.signup_source, member.signup_medium, member.signup_campaign].filter(Boolean).join(" · ") || "unknown"}</span></div>
              <div className="admin-target-row"><span className="admin-target-label">Profile</span><span className="admin-target-value">{member.is_public ? "Public" : "Private"}</span></div>
              <div className="admin-target-row"><span className="admin-target-label">Stripe customer</span><span className="admin-target-value">{member.has_stripe_customer ? "yes" : "no"}</span></div>
              <div className="admin-target-row"><span className="admin-target-label">User ID</span><span className="admin-target-value mono">{member.id}</span></div>
            </div>
          </section>

          <section className="admin-card">
            <h2 className="admin-card-title">Collection</h2>
            <div className="admin-mini-stats">
              {[["Owned", member.counts.owned], ["Wantlist", member.counts.wanted], ["For sale", member.counts.for_sale], ["Listings", member.counts.listings], ["Boxes", member.counts.boxes], ["Lists", member.counts.lists], ["Scans", member.counts.scans]].map(([label, n]) => (
                <div key={label} className="admin-mini-stat"><span>{n ?? "?"}</span>{label}</div>
              ))}
            </div>
          </section>
        </div>

        <section className="admin-card">
          <h2 className="admin-card-title">Memberships and access</h2>
          <div className="admin-switch-row">
            <div><strong>Founding pass</strong><p className="admin-footnote">Uses the same claim as sign-up, so the 100 cap and one pass per inbox still hold. A pass can&apos;t be taken back here.</p></div>
            {member.is_founding_collector
              ? <span className="admin-pill founding">Founder</span>
              : <button type="button" className="admin-btn admin-btn-primary" disabled={busy} onClick={() => { if (window.confirm(`Give @${member.username} a founding pass?`)) act("founding"); }}>Give founding pass</button>}
          </div>
          <Switch label="Marketplace" help={member.marketplace_allowed ? `Approved ${shortDate(member.marketplace_granted_at)}${member.marketplace_note ? `: ${member.marketplace_note}` : ""}` : "Can list books, make offers and buy while the marketplace is approved-only."} on={member.marketplace_allowed} busy={busy} onChange={(v) => act("marketplace", v)} />
          <Switch label="Pro (comped)" help="The in-app flag only. It doesn't create or cancel a Stripe subscription." on={member.is_pro} busy={busy} onChange={(v) => act("pro", v)} />
          <Switch label="Patron badge" help="For Patreon supporters." on={member.is_patron} busy={busy} onChange={(v) => act("patron", v)} />
        </section>

        {(member.messages.length > 0 || member.requests.length > 0) && (
          <section className="admin-card">
            <h2 className="admin-card-title">Their notes and requests</h2>
            {member.messages.map((m) => <div key={m.id} className="admin-note"><span className="admin-footnote">{when(m.created_at)}</span><p className="admin-issue-body">{m.body}</p></div>)}
            {member.messages.length > 0 && <p><Link className="admin-btn admin-btn-small" href={`/inbox/${encodeURIComponent(member.username)}`}>Open the thread</Link></p>}
            {member.requests.map((r) => <p key={r.id} className="admin-footnote">Book request {shortDate(r.created_at)}: {r.title}{r.issue_number ? ` #${r.issue_number}` : ""}{r.year ? ` (${r.year})` : ""}, {r.status.replace(/_/g, " ")}</p>)}
            <p><Link className="admin-link" href="/admin/issues">All open issues</Link></p>
          </section>
        )}

        {!member.is_admin && (
          <section className="admin-card admin-card-danger">
            <h2 className="admin-card-title">Offboarding</h2>
            <div className="admin-switch-row">
              <div><strong>Sign-in</strong><p className="admin-footnote">Suspending blocks signing in and can be undone. Their profile and books stay as they are.</p></div>
              {member.suspended
                ? <button type="button" className="admin-btn admin-btn-primary" disabled={busy} onClick={() => act("suspend", false)}>Restore sign-in</button>
                : <button type="button" className="admin-btn admin-btn-danger" disabled={busy} onClick={() => { if (window.confirm(`Suspend @${member.username}? They won't be able to sign in until you restore it.`)) act("suspend", true); }}>Suspend sign-in</button>}
            </div>
            <div className="admin-switch-row admin-delete-row">
              <div><strong>Delete account</strong><p className="admin-footnote">Permanent: removes their books, profile and login, the same as deleting their own account. Refused while they have marketplace orders or records. Type <strong>{member.username}</strong> to confirm.</p></div>
              <div className="admin-form">
                <input className="admin-input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder={member.username} autoComplete="off" aria-label="Type the username to confirm" />
                <button type="button" className="admin-btn admin-btn-danger" disabled={busy || confirmText.trim().toLowerCase() !== member.username.toLowerCase()} onClick={() => act("delete", true, { confirm: confirmText })}>Delete</button>
              </div>
            </div>
          </section>
        )}
      </>}
    </main>
  );
}
