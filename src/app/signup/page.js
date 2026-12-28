"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { getSupabaseClient } from "@/lib/supabase/client";
import { claimFoundingPass } from "@/lib/launchFlags";
import { trackEvent } from "@/lib/analytics";
import { evaluatePassword, passwordStrength, STRENGTH_LABELS, MIN_LENGTH } from "@/lib/passwordPolicy";
import { redirectAfterAuth, safeNextPath } from "@/lib/auth/postAuthRedirect";
import { getAttribution, attributionParams } from "@/lib/attribution";
import { authedFetch } from "@/lib/apiClient";
// import OAuthButtons from "@/components/OAuthButtons"; // re-enable with the <OAuthButtons /> usage below

// Avatar selection deferred to /profile/edit. Signup is now 3 fields
// (username, email, password). The legacy hero_XX set in /public/avatars/
// is on its way out — target is user-uploaded photos. The auth callback
// upserts profiles with avatar_key=null; the Header/profile views render
// an initial-letter chip as the default.
export default function SignUpPage() {
  const supabase = getSupabaseClient();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  const [resendMsg, setResendMsg] = useState(null);
  const [resending, setResending] = useState(false);

  const [submittedEmail, setSubmittedEmail] = useState("");

  // ?next= is where a new account lands. Search, issue pages and /start all
  // send it, and it used to be ignored here: everyone was dropped on an empty
  // /u/<username> no matter which comic they had just tried to save. Same
  // lazy-initializer pattern as /login, same open-redirect guard.
  const [nextPath] = useState(() => {
    if (typeof window === "undefined") return null;
    return safeNextPath(new URLSearchParams(window.location.search).get("next"));
  });

  // Funnel: fire signup_started once per visit, on the first field focus.
  // Distinguishes "landed on /signup and left" from "tried and failed".
  const startedRef = useRef(false);
  function markStarted() {
    if (startedRef.current) return;
    startedRef.current = true;
    trackEvent("signup_started", {
      next: nextPath || "",
      ...attributionParams(),
    });
  }

  function failSignup(reason, message) {
    trackEvent("signup_error", { reason });
    setErrorMsg(message);
  }

  async function handleResendConfirmation() {
    const emailToResend = (submittedEmail || email).trim().toLowerCase();

    if (!emailToResend) {
      setErrorMsg("Enter your email to resend confirmation.");
      return;
    }

    setResending(true);
    setResendMsg(null);
    setErrorMsg(null);

    const { data, error } = await supabase.auth.resend({
      type: "signup",
      email: emailToResend,
      options: {
        emailRedirectTo:
          typeof window !== "undefined"
            ? `${window.location.origin}/auth/callback`
            : undefined,
      },
    });

    console.log("RESEND DATA:", data);
    console.log("RESEND ERROR:", error);

    if (error) {
      setErrorMsg(error.message || "Unable to resend confirmation email.");
    } else {
      setResendMsg(`Confirmation email resent to ${emailToResend}. Check your inbox.`);
    }

    setResending(false);
  }

  async function handleSignup(e) {
    e.preventDefault();
    if (saving) return;

    setErrorMsg(null);
    setSuccessMsg(null);
    setResendMsg(null);

    const usernameNormalized = username.trim().toLowerCase();
    const emailNormalized = email.trim().toLowerCase();

    if (!/^[a-z0-9_]{3,20}$/.test(usernameNormalized)) {
      failSignup(
        "invalid_username",
        "Username must be 3–20 characters (letters, numbers, underscore)."
      );
      return;
    }

    // One shared policy with /reset-password. This used to be a bare
    // length >= 8 with NO confirm field at all, so a typo in the only
    // password box created an account nobody could log into.
    const verdict = evaluatePassword(password, {
      confirm: confirmPassword,
      username: usernameNormalized,
      email: emailNormalized,
    });
    if (!verdict.ok) {
      failSignup("weak_password", verdict.problems[0]);
      return;
    }

    setSaving(true);

    // Race signUp against a hard 15s timeout. Supabase's auth service
    // returns 504 upstream-request-timeout when its built-in SMTP relay
    // is throttled (which is happening pre-Resend-setup). Without this
    // race the signup spinner runs forever and the user gives up.
    // Campaign attribution and the return path ride on the account itself
    // (user_metadata), because the email-confirmation click usually opens a
    // different browser than the one that signed up, and localStorage does
    // not follow. /auth/callback reads signup_next back. Both values are
    // already sanitised: attribution by src/lib/attribution.js, next by
    // safeNextPath.
    const attribution = getAttribution();
    let data, error;
    try {
      const result = await Promise.race([
        supabase.auth.signUp({
          email: emailNormalized,
          password,
          options: {
            emailRedirectTo:
              typeof window !== "undefined"
                ? `${window.location.origin}/auth/callback`
                : undefined,
            data: {
              username: usernameNormalized,
              ...(attribution ? { signup_attribution: attribution } : {}),
              ...(nextPath ? { signup_next: nextPath } : {}),
            },
          },
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Supabase signup timed out")), 15000)
        ),
      ]);
      data = result?.data;
      error = result?.error;
    } catch (timeoutErr) {
      console.error("SIGNUP TIMEOUT:", timeoutErr);
      setSaving(false);
      failSignup(
        "timeout",
        "Email service is temporarily unavailable. Your confirmation " +
          "email can't be sent right now. Email comixcatalog@gmail.com " +
          "and we'll get you in manually."
      );
      return;
    }

    console.log("SIGNUP DATA:", data);
    console.log("SIGNUP ERROR:", error);

    if (error) {
      setSaving(false);

      console.error("SIGNUP FULL ERROR:", {
        name: error.name,
        message: error.message,
        status: error.status,
        cause: error.cause,
        raw: error,
      });

      const message = error.message?.toLowerCase() || "";
      const name = error.name?.toLowerCase() || "";

      if (
        message.includes("rate limit") ||
        message.includes("too many requests") ||
        message.includes("for security purposes") ||
        error.status === 429
      ) {
        failSignup(
          "rate_limited",
          "Too many signup attempts. Please wait a few minutes and try again."
        );
      } else if (message.includes("already registered") || message.includes("already exists")) {
        failSignup(
          "already_registered",
          "An account may already exist with this email. Try logging in or resending your confirmation email."
        );
      } else if (
        name.includes("retryable") ||
        message.includes("fetch") ||
        error.status === 504
      ) {
        failSignup(
          "service_timeout",
          "Signup service timed out. Please wait a few minutes and try again."
        );
      } else {
        failSignup(
          "unknown",
          error.message || "Unable to create account. Please try again."
        );
      }

      return;
    }

    const user = data?.user ?? null;
    const session = data?.session ?? null;

    // Signup itself succeeded here regardless of what happens with the
    // profile upsert below (which has its own, separate failure branch).
    trackEvent("signup_completed", {
      email_confirmation_required: !session,
      ...attributionParams(attribution),
    });

    // Only try client-side profile creation if we actually have a session.
    // If email confirmation is required, session may be null here even though signup succeeded.
    if (user && session) {
      const { error: profileError } = await supabase
        .from("profiles")
        .upsert(
          {
            id: user.id,
            username: usernameNormalized,
            is_public: true,
            // No entitlement flags here on purpose. Pro and the founding
            // badge are granted by the server after this row exists, so the
            // 100-pass cap can actually be enforced — see claimFoundingPass
            // below and src/lib/launchFlags.js for what this used to do.
          },
          { onConflict: "id" }
        );

      console.log("PROFILE UPSERT ERROR:", profileError);

      if (profileError) {
        // Do not fail the whole signup flow if auth user was created.
        setSuccessMsg(
          "Account created, but profile setup will finish after login or email confirmation."
        );
        setSaving(false);
        return;
      } else if (attribution) {
        await authedFetch("/api/attribution", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(attribution),
        }).catch(() => null);
        if (attribution.ref) {
          await authedFetch("/api/invites/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ref: attribution.ref }),
          }).catch(() => null);
        }
      }

      // Grant the founding pass, if any of the 100 are left. Server-side, so
      // the cap holds; non-fatal, so running out costs a promo rather than a
      // signup. Past 100 the account simply starts on free and meets the
      // normal upgrade path, which is the whole point of having a cap.
      const founding = await claimFoundingPass();
      // A pending pass waits on the emailed confirm link. Don't strand the
      // new account on this form: carry on to where they were headed, or to
      // the founding page, which tells them to check their email.
      if (founding.pending) {
        redirectAfterAuth(nextPath || "/founding-collectors?claim=sent");
        return;
      }

      // A session here means Supabase auto-confirmed the account (no email
      // confirmation configured, or it's off) — the user is already logged
      // in. Showing "check your email" and leaving them stranded on this
      // form was the bug: nothing ever sent them into the logged-in app.
      // Redirect straight into it, same landing logic /login uses.
      redirectAfterAuth(nextPath || `/u/${usernameNormalized}`);
      return;
    }

    // With confirmations on, Supabase answers a sign-up for an address that
    // already has an account with a stand-in user and no identities, and
    // sends nothing (so the form can't be used to test who is a member).
    // "Check your email" would leave them waiting for an email that never comes.
    if (user && Array.isArray(user.identities) && user.identities.length === 0) {
      setSaving(false);
      failSignup(
        "already_registered",
        "An account may already exist with this email. Try logging in, or reset your password from the login page."
      );
      return;
    }

    // No session: email confirmation is required (on since Dec 28, 2026), and
    // Supabase already sent the email as part of the signUp() call above.
    // Clicking it signs them in at /auth/callback, which also claims their
    // founding pass while any are open (no second email).
    setSubmittedEmail(emailNormalized);

    setSuccessMsg(
      `Almost there. We sent a link to ${emailNormalized}. Click it to confirm your account and you're in. ` +
        "If a Founding Collector pass is still open, that click claims it too."
    );

    setSaving(false);
    setPassword("");
    setConfirmPassword("");
    setUsername("");
  }

  return (
    <section className="auth-panel">
      <Link href="/" className="auth-brand" aria-label="ComixCatalog home">
        <Image
          src="/img/logos/cc_badge.png"
          alt=""
          width={56}
          height={56}
          className="auth-brand-badge"
          priority
        />
      </Link>

      <h1 className="auth-title">Create your account</h1>
      <p className="auth-subtitle">Free to start tracking your collection, values, grades, runs.</p>

      {/* OAuth temporarily hidden — pre-launch users were finding the
          Google flow clunky (extra redirects, /complete-profile gate,
          occasional session race). Re-enable by uncommenting the line
          below once that path is sharper. Component + auth callback
          remain in place. */}
      {/* <OAuthButtons /> */}

      <form onSubmit={handleSignup} className="auth-form">
        <div className="auth-field">
          <input
            id="signup-username"
            className="auth-input"
            type="text"
            required
            onFocus={markStarted}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            placeholder=" "
          />
          <label htmlFor="signup-username">Username</label>
        </div>

        <div className="auth-field">
          <input
            id="signup-email"
            className="auth-input"
            type="email"
            required
            onFocus={markStarted}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            placeholder=" "
          />
          <label htmlFor="signup-email">Email address</label>
        </div>

        <div className="auth-field">
          <input
            id="signup-password"
            className="auth-input"
            type="password"
            required
            onFocus={markStarted}
            minLength={MIN_LENGTH}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            placeholder=" "
            aria-describedby="signup-password-help"
          />
          <label htmlFor="signup-password">Password</label>
        </div>

        <PasswordGuide
          password={password}
          username={username}
          email={email}
          confirm={confirmPassword}
        />

        <div className="auth-field">
          <input
            id="signup-password-confirm"
            className="auth-input"
            type="password"
            required
            minLength={MIN_LENGTH}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            autoComplete="new-password"
            placeholder=" "
          />
          <label htmlFor="signup-password-confirm">Confirm password</label>
        </div>

        <button
          className="primary-btn auth-submit"
          type="submit"
          disabled={saving}
        >
          {saving ? "Creating account…" : "Create account"}
        </button>
      </form>

      <p className="auth-legal-notice">
        By creating an account, you agree to our{" "}
        <Link href="/terms" className="link">Terms of Service</Link> and{" "}
        <Link href="/privacy" className="link">Privacy Policy</Link>.
      </p>

      {errorMsg && <div className="auth-error">{errorMsg}</div>}

      {successMsg && (
        <div className="auth-success">
          <p>{successMsg}</p>
          <p style={{ marginTop: 8 }}>
            Not there in a minute? Check spam or promotions, then send it again.
          </p>

          <button
            type="button"
            className="auth-link-button"
            onClick={handleResendConfirmation}
            disabled={resending}
            style={{ marginTop: 8 }}
          >
            {resending ? "Resending..." : "Resend confirmation email"}
          </button>

          {resendMsg && (
            <div style={{ marginTop: 6, fontSize: 13 }}>
              {resendMsg}
            </div>
          )}
        </div>
      )}

      <p className="auth-footer">
        Already have an account?{" "}
        <Link
          href={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login"}
          className="link"
        >
          Log in
        </Link>
      </p>
    </section>
  );
}
// The rules, shown while typing rather than after a failed submit.
//
// Hidden until the field has something in it, so an empty form is not a wall
// of red. Once typing starts it is a live checklist: each rule says what it
// wants and turns on when met, and the meter reads 0 for anything below the
// length floor because such a password cannot be submitted at all.
function PasswordGuide({ password, username, email, confirm }) {
  if (!password) return null;

  const { checks } = evaluatePassword(password, { username, email, confirm });
  const score = passwordStrength(password);

  const rules = [
    [checks.length, `At least ${MIN_LENGTH} characters`],
    [checks.classes, "Mixes 3 of: lowercase, uppercase, number, symbol"],
    [checks.notCommon, "Not a commonly used password"],
    [checks.notIdentity, "Doesn't contain your username or email"],
    [checks.notTooLong, "Not longer than 72 characters"],
  ];
  // Only assert the match once they have started confirming, so the rule
  // does not sit there red while the second box is still empty.
  if (confirm) rules.push([checks.matches, "Both passwords match"]);

  return (
    <div className="pw-guide" id="signup-password-help">
      <div className="pw-meter" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={i < score ? `on s${score}` : ""} />
        ))}
      </div>
      <p className="pw-meter-label" aria-live="polite">
        {STRENGTH_LABELS[score]}
      </p>
      <ul className="pw-rules">
        {rules.map(([met, label]) => (
          <li key={label} className={met ? "met" : ""}>
            <span aria-hidden="true">{met ? "✓" : "○"}</span>
            {label}
          </li>
        ))}
      </ul>
    </div>
  );
}
