"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabaseClient } from "@/lib/supabase/client";
import { claimFoundingPass } from "@/lib/launchFlags";
import { redirectAfterAuth, safeNextPath } from "@/lib/auth/postAuthRedirect";
import { seedAttribution } from "@/lib/attribution";
import { authedFetch } from "@/lib/apiClient";

// Handles both the Google OAuth redirect and the email/password
// confirmation redirect (both use this exact URL as their
// redirectTo/emailRedirectTo — see OAuthButtons.js, login/page.js, and
// signup/page.js).
//
// FIXED (2026-09): this used to be a server route.js that called
// supabase.auth.exchangeCodeForSession(code) on a throwaway
// supabaseServer() client with nowhere to persist anything (see
// src/lib/supabase/server.js's comment), then immediately redirected the
// browser to /u/<username>. The exchange itself succeeded server-side, but
// the resulting session was only ever held in that request's memory — it
// was never written to the browser's localStorage. AuthContext reads
// exclusively from the browser's own persisted client
// (src/lib/supabase/client.js), so it saw no session at all: a user who
// had just "successfully" signed in landed on their profile page already
// logged out.
//
// Fix: this is now a client-rendered page, so whatever Supabase hands back
// in the redirect is processed by the browser's own persisted singleton
// client (getSupabaseClient()) instead of a throwaway one. Two shapes are
// both handled, because this app's browser client isn't configured with
// flowType: "pkce" (see client.js) and this repo's history shows the
// actual redirect shape received in practice has been a query-string
// ?code= (per the P0 fix log in docs/LAUNCH_CHECKLIST.md, which hit this
// route past a successful exchange):
//   1. supabase.auth.initialize() resolves the SDK's own automatic
//      detectSessionInUrl handling, which covers a hash-fragment
//      #access_token= redirect (the "implicit" shape) with zero extra code
//      needed on our part — it saves the session before initialize()
//      returns.
//   2. If that didn't produce a session but the URL has a ?code=, we call
//      exchangeCodeForSession(code) ourselves. auth-js's own automatic
//      detection gates a ?code= redirect behind a matching locally-stored
//      PKCE code_verifier (see _isPKCECallback in auth-js), which this
//      client never stores since it doesn't set flowType: "pkce" — so the
//      automatic path never fires for this shape and we have to call it
//      explicitly. This is the same call the old server route made (see
//      the FIXED note above); the exchange itself was never the broken
//      part, only where its result got stored.
// Either way, the outcome we need is the same: a real session saved into
// this browser's localStorage before we read user.user_metadata and touch
// the profiles table.
export default function AuthCallbackPage() {
  const router = useRouter();
  const [errorMsg, setErrorMsg] = useState(null);
  const ranRef = useRef(false);

  useEffect(() => {
    // This flow is not safely re-entrant (single-use code, one profile
    // upsert we don't want to fire twice), so guard against React Strict
    // Mode's dev-only double-invoke of effects.
    if (ranRef.current) return;
    ranRef.current = true;

    let cancelled = false;

    async function finish() {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("code");
      const hasHashToken = window.location.hash.includes("access_token");

      // An expired or already-used confirmation link comes back as
      // #error=access_denied&error_code=otp_expired (or in the query). Send
      // it to /login, which explains and offers a fresh link, instead of a
      // bare login form with no word about what happened.
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      if (!code && !hasHashToken && (params.get("error") || hashParams.get("error"))) {
        // A full page load, not router.replace: /login reads ?error= once, on its
        // first render, and a client-side hop renders it before the address
        // changes, so the explanation never showed (found live Dec 28, 2026).
        window.location.replace("/login?error=confirmation_failed");
        return;
      }

      if (!code && !hasHashToken) {
        router.replace("/login");
        return;
      }

      const supabase = getSupabaseClient();

      // Covers the hash-fragment (#access_token=) shape automatically; a
      // harmless no-op otherwise.
      const { error: initError } = await supabase.auth.initialize();
      if (cancelled) return;

      let session = (await supabase.auth.getSession()).data.session;
      if (cancelled) return;

      // Auto-detection didn't produce a session but we have a ?code= —
      // exchange it explicitly (see comment above for why the automatic
      // path doesn't handle this shape in this app).
      if (!session && code) {
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(
          code
        );
        if (cancelled) return;

        if (exchangeError) {
          console.error("AUTH CALLBACK EXCHANGE ERROR:", exchangeError);
          window.location.replace("/login?error=confirmation_failed");
          return;
        }

        session = (await supabase.auth.getSession()).data.session;
        if (cancelled) return;
      }

      if (!session?.user) {
        if (initError) console.error("AUTH CALLBACK INIT ERROR:", initError);
        console.error("AUTH CALLBACK: no session established");
        window.location.replace("/login?error=session_failed");
        return;
      }

      const user = session.user;
      const username = user.user_metadata?.username;
      const avatarKey = user.user_metadata?.avatar_key || null;

      if (!username) {
        // Google doesn't supply a username — /complete-profile collects
        // one. The session already exists in localStorage at this point,
        // so that page's own supabase.auth.getUser() check sees a real
        // logged-in user, same as this page just confirmed.
        router.replace("/complete-profile");
        return;
      }

      // Same client-side upsert pattern already used by /signup and
      // /complete-profile — RLS allows an authenticated user to write
      // their own profiles row under the anon key, so no service-role API
      // route is needed here.
      const { error: profileError } = await supabase.from("profiles").upsert(
        {
          id: user.id,
          username,
          avatar_key: avatarKey,
          is_public: true,
          // No entitlement flags here on purpose — the server grants them
          // after this row exists, so the 100-pass cap is enforceable. Same
          // treatment as the email/password path.
        },
        { onConflict: "id" }
      );
      if (cancelled) return;

      if (profileError) {
        console.error("AUTH CALLBACK PROFILE UPSERT ERROR:", profileError);
        router.replace("/complete-profile");
        return;
      }

      // Same founding-pass grant the email/password signup does, so an OAuth
      // user gets identical treatment and counts against the same 100.
      // Since Dec 28, 2026 the click that brought an email sign-up here is
      // the founding confirmation too, so this grants the pass outright.
      const founding = await claimFoundingPass();
      if (cancelled) return;

      // signup_next is the ?next= the account was created with (set by
      // /signup — e.g. /library for someone who came from /start, or the
      // issue they tried to save). It has to come from user_metadata: the
      // confirmation link usually opens in a different browser than the one
      // that signed up. Re-checked here because metadata is user-writable.
      seedAttribution(user.user_metadata?.signup_attribution);
      await authedFetch("/api/attribution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(user.user_metadata?.signup_attribution || {}),
      }).catch(() => null);
      const inviteRef = user.user_metadata?.signup_attribution?.ref;
      if (inviteRef) {
        await authedFetch("/api/invites/accept", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ref: inviteRef }),
        }).catch(() => null);
      }
      const next = safeNextPath(user.user_metadata?.signup_next);
      // A new pass lands on the founders page, where it shows with its number,
      // unless they signed up on the way to something (saving a comic).
      redirectAfterAuth(next || (founding.fresh ? "/founding-collectors" : `/u/${username}`));
    }

    finish().catch((err) => {
      if (cancelled) return;
      console.error("AUTH CALLBACK UNEXPECTED ERROR:", err);
      setErrorMsg("Something went wrong finishing sign-in.");
    });

    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <section className="auth-panel">
      <h1 className="auth-title">Signing you in…</h1>
      <p className="auth-subtitle">
        {errorMsg || "Hang tight, this only takes a second."}
      </p>
    </section>
  );
}
