"use client";

// The inbox in a popup, on any page: the header's inbox button opens it
// (src/lib/chatDock.js). Desktop: a panel docked bottom-right, so you can
// reply and keep browsing. Phones: a full-screen sheet over the page; closing
// it puts you back where you were. Phones (Dec 2026, Tony: "it should open
// smaller"): a bottom sheet over about two thirds of the screen with the page
// dimmed behind it; the handle grows it to full height and back, a tap on the
// dimmed page closes it, and it rides above the on-screen keyboard. Reuses the inbox's list and conversation
// components in their "dock" variant. Hidden on /inbox, which already shows
// both. Where you were (open, which conversation) survives page changes and
// reloads in this tab.
// Wide desktops (Jan 2027, Tony: "we dont want messages obscuring content"):
// from 1280px the dock is a column down the right edge and the page narrows
// beside it (html[data-dock-open] pads the body, globals.css), so nothing is
// ever underneath it. Narrower desktops keep the floating panel, which sits
// under the header so its menus open over it.

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useInboxThreads } from "@/hooks/useInboxThreads";
import { useUnreadMessageCount } from "@/hooks/useUnreadMessageCount";
import { OPEN_CHAT_DOCK_EVENT } from "@/lib/chatDock";
import ThreadList from "@/components/inbox/ThreadList";
import ThreadView from "@/components/inbox/ThreadView";
import styles from "./ChatDock.module.css";

const STORAGE_KEY = "cc:chat-dock";
// The size a member dragged the panel to, kept across visits (desktop only).
const SIZE_KEY = "cc:chat-dock-size";
const MIN_W = 320;
const MIN_H = 360;
const DOCKED_QUERY = "(min-width: 1280px)";
const DOCKED_MAX_W = 560;

// The column's width: the member's saved width, as long as the page beside
// it keeps 900px (its layouts respond to the window width, not the space
// left beside the column).
function dockedWidth(w) {
  const max = Math.max(MIN_W, Math.min(DOCKED_MAX_W, window.innerWidth - 900));
  return Math.round(Math.min(max, Math.max(MIN_W, Number(w) || 380)));
}

function clampSize({ w, h }) {
  const maxW = Math.max(MIN_W, window.innerWidth - 40);
  const maxH = Math.max(MIN_H, window.innerHeight - 96);
  return {
    w: Math.round(Math.min(maxW, Math.max(MIN_W, Number(w) || 380))),
    h: Math.round(Math.min(maxH, Math.max(MIN_H, Number(h) || 600))),
  };
}

function readSize() {
  try {
    const saved = JSON.parse(localStorage.getItem(SIZE_KEY) || "null");
    return saved && Number(saved.w) && Number(saved.h) ? clampSize(saved) : null;
  } catch {
    return null;
  }
}

function saveSize(size) {
  try {
    if (size) localStorage.setItem(SIZE_KEY, JSON.stringify(size));
    else localStorage.removeItem(SIZE_KEY);
  } catch { /* private mode */ }
}

function readSaved() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null");
    return saved && typeof saved === "object" ? saved : null;
  } catch {
    return null;
  }
}

function save(state) {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* private mode */ }
}

// Mounted only while the dock shows the list, so closed docks don't poll.
function DockList({ user, onSelect }) {
  const { threads, error } = useInboxThreads(user);
  return <ThreadList threads={threads} error={error} variant="dock" onSelect={onSelect} />;
}

export default function ChatDock() {
  const { user } = useAuth();
  const pathname = usePathname();
  const unread = useUnreadMessageCount();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState(null);
  const panelRef = useRef(null);
  const [size, setSize] = useState(null);
  // Phones: the sheet's full-height state and the visible viewport (keyboard).
  const [tall, setTall] = useState(false);
  const [viewport, setViewport] = useState(null);
  const [docked, setDocked] = useState(false);
  const dockedRef = useRef(false);
  const onInbox = /^\/inbox(\/|$)/.test(pathname || "");

  // Restore after a reload.
  useEffect(() => {
    const saved = readSaved();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved?.open) { setOpen(true); setUsername(saved.username ?? null); }
  }, []);

  useEffect(() => { save({ open, username }); }, [open, username]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setSize(readSize()); }, []);

  useEffect(() => {
    const query = window.matchMedia(DOCKED_QUERY);
    const apply = () => { dockedRef.current = query.matches; setDocked(query.matches); };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  // Drag the top-left corner: the panel is anchored bottom-right, so it
  // grows up and to the left. Double-click puts it back to the default.
  const startResize = useCallback((event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    const start = { x: event.clientX, y: event.clientY, w: rect.width, h: rect.height };
    let latest = null;
    // The column only gets wider or narrower; it keeps the floating height.
    const column = dockedRef.current;
    const keepH = Number(readSize()?.h) || 600;
    const onMove = (move) => {
      const w = start.w + (start.x - move.clientX);
      latest = column
        ? { w: dockedWidth(w), h: keepH }
        : clampSize({ w, h: start.h + (start.y - move.clientY) });
      setSize(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      if (latest) saveSize(latest);
    };
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);

  const resetSize = useCallback(() => { setSize(null); saveSize(null); }, []);

  const resizeByKey = useCallback((event) => {
    const step = event.shiftKey ? 60 : 20;
    const grow = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key];
    if (!grow) return;
    event.preventDefault();
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    const next = dockedRef.current
      ? { w: dockedWidth(rect.width + grow[0]), h: Number(readSize()?.h) || 600 }
      : clampSize({ w: rect.width + grow[0], h: rect.height + grow[1] });
    setSize(next);
    saveSize(next);
  }, []);

  useEffect(() => {
    const onOpen = (event) => {
      setOpen(true);
      setUsername(event.detail?.username ?? null);
    };
    window.addEventListener(OPEN_CHAT_DOCK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_DOCK_EVENT, onOpen);
  }, []);

  const close = useCallback(() => setOpen(false), []);
  const visible = Boolean(open && user && !onInbox);

  useEffect(() => {
    if (!visible) return undefined;
    const onKey = (event) => {
      // Escape closes the emoji picker first; that one stops here.
      if (event.key === "Escape" && !document.querySelector("[role='dialog'][aria-label*='emoji' i], [role='dialog'][aria-label='React to message']")) close();
    };
    document.addEventListener("keydown", onKey);
    // Phones: the sheet covers the page, so the page shouldn't scroll under it.
    const phone = window.matchMedia("(max-width: 640px)").matches;
    const previous = document.body.style.overflow;
    if (phone) document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    // The on-screen keyboard shrinks the visual viewport, not the layout one,
    // in current mobile browsers; follow it so the composer stays in view.
    const vv = phone ? window.visualViewport : null;
    const track = () => {
      if (!vv) return;
      setViewport({ h: Math.round(vv.height), bottom: Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) });
    };
    track();
    vv?.addEventListener("resize", track);
    vv?.addEventListener("scroll", track);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (phone) document.body.style.overflow = previous;
      vv?.removeEventListener("resize", track);
      vv?.removeEventListener("scroll", track);
    };
  }, [visible, close]);

  const column = visible && docked;
  const columnWidth = column ? dockedWidth(size?.w) : 0;

  // Make room for the column: the page narrows instead of sliding under it.
  useEffect(() => {
    if (!column) return undefined;
    const root = document.documentElement;
    root.dataset.dockOpen = "1";
    root.style.setProperty("--dock-space", `${columnWidth}px`);
    return () => {
      delete root.dataset.dockOpen;
      root.style.removeProperty("--dock-space");
    };
  }, [column, columnWidth]);

  if (!visible) return null;

  const activity = Math.max(0, Number(unread.notifications) || 0) + Math.max(0, Number(unread.followers) || 0) + Math.max(0, Number(unread.purchases) || 0);

  const dockStyle = {
    ...(size ? { "--dock-w": `${size.w}px`, "--dock-h": `${size.h}px` } : {}),
    ...(column ? { "--dock-w": `${columnWidth}px` } : {}),
    ...(viewport ? { "--vv-h": `${viewport.h}px`, "--vv-bottom": `${viewport.bottom}px` } : {}),
  };

  return (
    <>
    <div className={styles.backdrop} onClick={close} aria-hidden="true" />
    <section
      ref={panelRef}
      tabIndex={-1}
      className={`${styles.dock} ${tall ? styles.tall : ""} ${column ? styles.docked : ""}`}
      role="dialog"
      aria-label="Messages"
      aria-modal="false"
      style={dockStyle}
    >
      <button
        type="button"
        className={styles.handle}
        onClick={() => setTall((t) => !t)}
        aria-label={tall ? "Make messages smaller" : "Make messages full screen"}
        aria-expanded={tall}
      >
        <span aria-hidden="true" />
      </button>
      <button
        type="button"
        className={styles.resize}
        onPointerDown={startResize}
        onDoubleClick={resetSize}
        onKeyDown={resizeByKey}
        aria-label={column ? "Resize messages (left and right arrows; double-click to reset)" : "Resize messages (arrow keys; double-click to reset)"}
        title={column ? "Drag to make messages wider or narrower. Double-click to reset." : "Drag to resize. Double-click to reset."}
      />
      <header className={styles.bar}>
        <strong className={styles.title}>Messages</strong>
        {activity > 0 && (
          <Link href="/inbox" className={styles.activity} onClick={close}>
            {activity} new in inbox
          </Link>
        )}
        <Link
          href={username ? `/inbox/${encodeURIComponent(username)}` : "/inbox"}
          className={styles.iconButton}
          onClick={close}
          aria-label="Open full inbox"
          title="Open full inbox"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 3h6v6" /><path d="M9 21H3v-6" /><path d="M21 3l-7 7" /><path d="M3 21l7-7" />
          </svg>
        </Link>
        <button type="button" className={styles.iconButton} onClick={close} aria-label="Close messages" title="Close (Esc)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M18 6 6 18" /><path d="M6 6l12 12" />
          </svg>
        </button>
      </header>
      <div className={styles.body}>
        {username ? (
          <Suspense fallback={null}>
            <ThreadView key={username} username={username} variant="dock" onBack={() => setUsername(null)} />
          </Suspense>
        ) : (
          <DockList user={user} onSelect={setUsername} />
        )}
      </div>
    </section>
    </>
  );
}
