"use client";

// "Invite a friend": opens a small panel with the invite link in plain view,
// Copy link, Email it, and on phones the system share sheet. It used to go
// straight to the share sheet or the clipboard and, when either failed (a
// Windows PC's share sheet often has nowhere to send it, and clipboard access
// can be refused), said only "Could not share link" with no link to copy
// (annie, 2026-12-31: "I can't send out an invite").

import { useEffect, useId, useRef, useState } from "react";
import { buildInviteShare, inviteEmailHref } from "@/lib/invites";
import { trackEvent } from "@/lib/analytics";
import { useAuth } from "@/context/AuthContext";

function canUseShareSheet() {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  // Desktop browsers have navigator.share too, but their share sheet is where
  // invites went to die. Offer it on touch devices only.
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
}

export default function InviteButton({ username, ownerId, className = "profile-action-btn", onShared }) {
  const { user, loading } = useAuth();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [shareSheet, setShareSheet] = useState(false);
  const input = useRef(null);
  const wrap = useRef(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return undefined;
    input.current?.select();
    const onKey = (event) => { if (event.key === "Escape") setOpen(false); };
    const onDown = (event) => { if (wrap.current && !wrap.current.contains(event.target)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  if (loading || !user || (ownerId && user.id !== ownerId)) return null;
  const payload = buildInviteShare(username);
  if (!payload) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(payload.url);
      setMessage("Link copied. Paste it in a text, email or post.");
      // No onShared here: the header menu closes on it, which would hide
      // the confirmation.
      trackEvent("invite_shared", { method: "copy" });
    } catch {
      input.current?.focus();
      input.current?.select();
      setMessage("Press Ctrl+C (or Cmd+C) to copy the selected link.");
    }
  }

  async function share() {
    try {
      await navigator.share(payload);
      trackEvent("invite_shared", { method: "share" });
      onShared?.();
    } catch (error) {
      if (error?.name !== "AbortError") setMessage("That didn't open. Copy the link instead.");
    }
  }

  return (
    <span className="invite-button-wrap" ref={wrap}>
      <button
        type="button"
        className={className}
        onClick={() => { setShareSheet(canUseShareSheet()); setMessage(""); setOpen((value) => !value); }}
        aria-expanded={open}
        aria-controls={panelId}
      >
        Invite a friend
      </button>
      {open && (
        <span className="invite-panel" id={panelId} role="group" aria-label="Your invite link">
          <span className="invite-panel-title">Your invite link</span>
          <input
            ref={input}
            className="invite-panel-link"
            type="text"
            readOnly
            value={payload.url}
            onFocus={(event) => event.target.select()}
            aria-label="Invite link"
          />
          <span className="invite-panel-actions">
            <button type="button" className="invite-panel-btn is-primary" onClick={copy}>Copy link</button>
            <a
              className="invite-panel-btn"
              href={inviteEmailHref(payload)}
              onClick={() => { trackEvent("invite_shared", { method: "email" }); onShared?.(); }}
            >
              Email it
            </a>
            {shareSheet && <button type="button" className="invite-panel-btn" onClick={share}>Share...</button>}
          </span>
          <span className="invite-share-status" aria-live="polite">{message}</span>
        </span>
      )}
    </span>
  );
}
