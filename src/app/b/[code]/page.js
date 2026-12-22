"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { authedFetch } from "@/lib/apiClient";
import { useAuth } from "@/context/AuthContext";
import { BOX_SIGNUP_PATH, normalizeBoxCode } from "@/lib/boxes";

export default function BoxLandingPage() {
  const { code: rawCode } = useParams(); const router = useRouter(); const { user, loading: authLoading } = useAuth();
  const code = normalizeBoxCode(rawCode); const [state, setState] = useState("loading"); const [owner, setOwner] = useState(null);
  useEffect(() => { if (authLoading) return; if (!code) { // eslint-disable-next-line react-hooks/set-state-in-effect
    setState("missing"); return; } (async () => { try { const response = await authedFetch(`/api/boxes/code/${code}`, { cache: "no-store" }); const data = await response.json().catch(() => ({})); if (!response.ok) { setState("missing"); return; } if (data.owner) { router.replace(`/library?box=${data.box.id}`); return; } setOwner(data); setState("stranger"); } catch { setState("missing"); } })(); }, [authLoading, code, router]);
  if (state === "loading") return <main className="box-scan-page"><div className="box-scan-card">Opening box...</div></main>;
  if (state === "missing") return <main className="box-scan-page"><div className="box-scan-card"><h1>No box has that code.</h1><p>Check the label and try again.</p><Link className="box-button box-button-primary" href="/b">Enter another code</Link></div></main>;
  const username = owner?.username;
  return <main className="box-scan-page"><div className="box-scan-card"><p className="box-kicker">ComixCatalog box</p><h1>{username ? <>This box belongs to <Link href={`/u/${username}`}>@{username}</Link></> : "This box belongs to a ComixCatalog collector"}</h1><p>ComixCatalog members label their longboxes and scan them to see what&apos;s inside.</p><Link className="box-button box-button-primary" href={BOX_SIGNUP_PATH}>Catalog your own longboxes</Link>{!user && <Link className="box-scan-signin" href={`/login?next=/b/${code}`}>Is this your box? Sign in</Link>}</div></main>;
}
