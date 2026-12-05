"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { trackEvent } from "@/lib/analytics";

const PREFIX = "cc:follow-prompt:first-book:";
const INSTAGRAM_URL = "https://www.instagram.com/comixcatalog?utm_source=comixcatalog&utm_medium=follow_prompt&utm_campaign=first_book";
const YOUTUBE_URL = "https://www.youtube.com/@comixcatalog?sub_confirmation=1&utm_source=comixcatalog&utm_medium=follow_prompt&utm_campaign=first_book";

function shownFor(userId) {
  try { return window.localStorage.getItem(`${PREFIX}${userId}`) === "1"; } catch { return false; }
}

function markShown(userId) {
  try { window.localStorage.setItem(`${PREFIX}${userId}`, "1"); } catch { /* prompt state is best effort */ }
}

export default function FollowPrompt() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [promptUserId, setPromptUserId] = useState(null);

  useEffect(() => {
    function onFirstOwned(event) {
      if (!user?.id || event.detail?.userId !== user.id || shownFor(user.id)) return;
      markShown(user.id);
      setPromptUserId(user.id);
      setOpen(true);
      trackEvent("follow_prompt_shown", { placement: "first_book" });
    }
    window.addEventListener("comixcatalog:first-owned-book", onFirstOwned);
    return () => window.removeEventListener("comixcatalog:first-owned-book", onFirstOwned);
  }, [user?.id]);

  if (!open || promptUserId !== user?.id) return null;
  const follow = (network) => trackEvent("follow_prompt_click", { network });
  return (
    <aside className="follow-prompt" role="dialog" aria-labelledby="follow-prompt-title">
      <button type="button" className="follow-prompt-close" aria-label="Close" onClick={() => setOpen(false)}>×</button>
      <p className="follow-prompt-kicker">FIRST BOOK IN</p>
      <h2 id="follow-prompt-title">Keep collecting with us.</h2>
      <p>Your first book is in. Follow @comixcatalog on Instagram and YouTube for keys, values and new features.</p>
      <div className="follow-prompt-actions">
        <a href={INSTAGRAM_URL} target="_blank" rel="noreferrer" onClick={() => follow("instagram")}>Instagram</a>
        <a href={YOUTUBE_URL} target="_blank" rel="noreferrer" onClick={() => follow("youtube")}>YouTube</a>
      </div>
    </aside>
  );
}
