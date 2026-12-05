"use client";

// "New on the blog": when someone who was here before a post went up comes
// back after it, the post opens in a pop-up once (Tony, 2026-12-05). Rules
// are in src/lib/blogReturn.js. Mounted once in the root layout.
//
// Cost: one fetch per browser session to /api/blog/latest, which the edge
// caches for 5 minutes, so the database sees at most one read per 5 minutes.

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import Markdown from "@/components/Markdown";
import { shouldShowReturnPost, isQuietPath } from "@/lib/blogReturn";
import styles from "./BlogReturnModal.module.css";

const LAST_VISIT_KEY = "cc:last-visit";
const SEEN_KEY = "cc:blog-popup-seen";
const SESSION_KEY = "cc:blog-popup-checked";
const ATTRIBUTION_KEY = "cc:attribution";

function readLocal(key) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeLocal(key, value) {
  try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
}

function firstTouchTime() {
  try {
    const saved = JSON.parse(readLocal(ATTRIBUTION_KEY) || "null");
    return Number(saved?.ts) || null;
  } catch {
    return null;
  }
}

// The visit before this one. Read once per browser session, then this
// visit's time is stored, so "before" means before this session started.
function previousVisit() {
  try {
    const cached = window.sessionStorage.getItem(LAST_VISIT_KEY);
    if (cached !== null) return cached || null;
    const prev = readLocal(LAST_VISIT_KEY);
    window.sessionStorage.setItem(LAST_VISIT_KEY, prev || "");
    writeLocal(LAST_VISIT_KEY, new Date().toISOString());
    return prev;
  } catch {
    return null;
  }
}

export default function BlogReturnModal() {
  const pathname = usePathname();
  const { user, loading } = useAuth();
  const [post, setPost] = useState(null);
  const closeRef = useRef(null);
  const checked = useRef(false);

  // Record the visit even on pages that never show the pop-up.
  useEffect(() => { previousVisit(); }, []);

  useEffect(() => {
    if (loading || checked.current || isQuietPath(pathname)) return undefined;
    let cancelled = false;
    try {
      if (window.sessionStorage.getItem(SESSION_KEY)) return undefined;
      window.sessionStorage.setItem(SESSION_KEY, "1");
    } catch { /* still check once per page load */ }
    checked.current = true;

    const lastVisit = previousVisit();
    const firstTouch = firstTouchTime();
    const accountCreatedAt = user?.created_at ?? null;
    // Nothing to compare against means a first visit: skip the fetch.
    if (!lastVisit && !firstTouch && !accountCreatedAt) return undefined;

    const timer = window.setTimeout(() => {
      fetch("/api/blog/latest")
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (cancelled || !data?.post) return;
          const show = shouldShowReturnPost({
            post: data.post,
            lastVisit,
            firstTouch,
            accountCreatedAt,
            seenSlug: readLocal(SEEN_KEY),
            path: window.location.pathname,
          });
          if (!show) return;
          writeLocal(SEEN_KEY, data.post.slug);
          setPost(data.post);
        })
        .catch(() => {});
    }, 1500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [loading, pathname, user]);

  const close = useCallback(() => setPost(null), []);

  useEffect(() => {
    if (!post) return undefined;
    const onKey = (event) => { if (event.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [post, close]);

  if (!post) return null;

  const date = post.published_at
    ? new Date(post.published_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
    : "";

  return (
    <div className={styles.backdrop} onClick={close}>
      <article
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby="blog-return-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className={styles.head}>
          <span className={styles.kicker}>New on the blog{date ? ` · ${date}` : ""}</span>
          <button ref={closeRef} type="button" className={styles.close} onClick={close} aria-label="Close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6 6 18" /><path d="M6 6l12 12" />
            </svg>
          </button>
        </header>
        <div className={styles.scroll}>
          <h2 id="blog-return-title" className={styles.title}>{post.title}</h2>
          {post.excerpt && <p className={styles.lede}>{post.excerpt}</p>}
          <div className={`blog-post-body ${styles.body}`}>
            <Markdown source={post.content || ""} />
          </div>
        </div>
        <footer className={styles.foot}>
          <Link href={`/blog/${encodeURIComponent(post.slug)}`} className={styles.primary} onClick={close}>
            Open the post and comments
          </Link>
          <button type="button" className={styles.secondary} onClick={close}>
            Back to the site
          </button>
        </footer>
      </article>
    </div>
  );
}
