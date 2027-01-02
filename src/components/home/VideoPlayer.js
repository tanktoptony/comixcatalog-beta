"use client";

import { useEffect, useRef } from "react";
import { YOUTUBE_SUBSCRIBE_URL } from "@/lib/homeMedia";
import { trackEvent } from "@/lib/analytics";
import styles from "./VideoPlayer.module.css";

// Plays a YouTube video over the page instead of sending the visitor off to
// YouTube (Tony: members shouldn't need separate windows to use the site).
// video: { id, title, kind } where kind "short" gets a vertical frame.
// Used by New from ComixCatalog and What we're excited about.
export default function VideoPlayer({ video, onClose }) {
  const closeRef = useRef(null);
  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = previous; };
  }, [onClose]);
  return (
    <div className={styles.playerBackdrop} onClick={onClose}>
      <div className={`${styles.player} ${video.kind === "short" ? styles.playerShort : ""}`} role="dialog" aria-modal="true" aria-label={video.title} onClick={(event) => event.stopPropagation()}>
        <div className={styles.frame}>
          <iframe src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.id)}?autoplay=1&rel=0&modestbranding=1`} title={video.title} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
        </div>
        <div className={styles.playerBar}>
          <strong>{video.title}</strong>
          {video.ours !== false && (
            <a href={YOUTUBE_SUBSCRIBE_URL} target="_blank" rel="noopener" onClick={() => trackEvent("channel_subscribe", { from: "player" })}>Subscribe on YouTube</a>
          )}
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close video">Close</button>
        </div>
      </div>
    </div>
  );
}
