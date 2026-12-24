"use client";

import { useEffect, useState } from "react";
import { authedFetch } from "@/lib/apiClient";
import { SELLER_PROMISE } from "@/lib/sellerPromise";

const VERSION_DATE = new Date(`${SELLER_PROMISE.date}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export default function SellerPromiseAgree({ compact = false, onAccepted }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { let live = true; authedFetch("/api/seller-promise").then(async (res) => { if (!live || res.status === 401) return; const data = await res.json().catch(() => ({})); if (res.ok) setStatus(data); }).catch(() => {}); return () => { live = false; }; }, []);
  async function agree() {
    setBusy(true); setError("");
    try {
      const res = await authedFetch("/api/seller-promise", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: SELLER_PROMISE.version }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save your agreement.");
      setStatus(data); onAccepted?.(data);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const body = <>
    {compact && <h2>{SELLER_PROMISE.title}</h2>}<p>{SELLER_PROMISE.intro}</p>
    <ol>{SELLER_PROMISE.points.map(([lead, text]) => <li key={lead}><strong>{lead}</strong> {text}</li>)}</ol>
    <p>{SELLER_PROMISE.footer}</p><p className="sp-version">Version {SELLER_PROMISE.version}, {VERSION_DATE}</p>
  </>;
  const action = <>
    {status?.accepted_at ? <p className="sp-agreed">You agreed on {new Date(status.accepted_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.</p> : status && !status.unavailable && <button type="button" className="primary-btn" onClick={agree} disabled={busy}>{busy ? "Saving..." : "I agree to the Seller Promise"}</button>}
    {error && <p role="alert" className="le-error">{error}</p>}
  </>;
  return compact
    ? <div className="sp sp-compact"><details><summary>Read the Seller Promise</summary><div>{body}</div></details>{action}</div>
    : <section className="sp">{body}{action}</section>;
}
