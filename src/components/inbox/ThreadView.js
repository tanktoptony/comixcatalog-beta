"use client";

// One conversation: messages between you and `username`. Rendered by
// /inbox/[username] (variant "pane", the right side of the two-pane inbox)
// and by the chat dock (variant "dock"). Realtime via Supabase
// postgres_changes, with a 10 s polling fallback in case the websocket
// drops. Messages are marked read only while the conversation is on screen.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { inboxCache } from "@/lib/inboxCache";
import { authedFetch } from "@/lib/apiClient";
import { findOffPlatformPaymentTerms } from "@/lib/messageContent";
import { hasOutsideLink, linkedIssueIds, messageParts } from "@/lib/messageLinks";
import { canEditMessage, editMinutesLeft } from "@/lib/messageEdit";
import { UNREAD_CHANGED_EVENT } from "@/hooks/useUnreadMessageCount";
import Link from "next/link";
import Avatar from "@/components/Avatar";
import { useAuth } from "@/context/AuthContext";
import { getSupabaseClient } from "@/lib/supabase/client";
import styles from "./ThreadView.module.css";
import ReportButton from "@/components/ReportButton";
import { firstUnreadId, messageDateLabel, messageTime, shouldStartMessageGroup } from "@/lib/messageThreads";
import { QUICK_REACTIONS, groupReactions, replaceShortcodes, searchEmoji, shortcodeFor, shortcodeQueryAt, toggleReactionRows } from "@/lib/emoji";
import { buildReply, quoteSnippet, splitQuote } from "@/lib/messageQuote";
import EmojiPicker from "@/components/inbox/EmojiPicker";
import { issueNumberSuffix } from "@/lib/issueNumberLabel";

const REACTION_COLUMNS = "message_id, user_id, emoji, created_at";
const MESSAGE_SELECT = "id, sender_id, recipient_id, body, is_system, order_id, gcd_issue_id, collection_id, read_at, created_at";
// edited_at arrives with migration 0125; until then the thread loads without
// it and Edit stays hidden.
const MESSAGE_SELECT_EDITS = `${MESSAGE_SELECT}, edited_at`;
// Reactions are fetched for the newest messages only; older ones keep theirs
// in the database but rarely matter in a long conversation.
const REACTION_WINDOW = 200;

const MAX_BODY = 4000;
// Shown to everyone, including people who can't use checkout yet, so it can't point at checkout.
const PAYMENT_WARNING = "Heads up: ComixCatalog only protects Buy now orders. Friends and Family, Zelle, wires and gift cards have no protection at all, which is exactly why scammers ask for them. Agree on a price here, then have the seller set it on the listing and pay with Buy now.";

// Event handlers read the clock through this, outside render.
function clockNow() {
  return Date.now();
}

function deliveryStatus(message) {
  if (message.__optimistic) return { label: "Sending…", read: false };
  if (message.read_at) return { label: `Read ${formatTimestamp(message.read_at)}`, read: true };
  return { label: "Delivered", read: false };
}

function formatTimestamp(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// variant: "pane" (inbox page) or "dock" (popup). onBack replaces the back
// link with a button (the dock goes back to its list without navigating).
export default function ThreadView({ username, variant = "pane", onBack }) {
  const router = useRouter();
  const { user, profile: myProfile, loading: authLoading } = useAuth();

  // Cached copies from this tab (src/lib/inboxCache.js) render immediately;
  // the effects below refresh them.
  const [otherProfile, setOtherProfile] = useState(() =>
    user ? inboxCache(user.id).profiles.get(username) ?? null : null
  );
  const [messages, setMessages] = useState(() => {
    if (!user) return null;
    const p = inboxCache(user.id).profiles.get(username);
    return p ? inboxCache(user.id).messages.get(p.id) ?? null : null;
  });
  // "Make an offer" on a marketplace listing links here with ?about=<book>,
  // so the first message starts with the book already named.
  // Only the inbox page reads these; the dock ignores the page's query string.
  const searchParams = useSearchParams();
  const query = variant === "pane" ? searchParams : new URLSearchParams();
  const about = query.get("about");
  const issueParam = Number(query.get("issue"));
  const copyParam = query.get("copy");
  const askKind = ["sell", "have", "want"].includes(query.get("ask")) ? query.get("ask") : null;
  const [attachedBook, setAttachedBook] = useState(null);
  const [contextRemoved, setContextRemoved] = useState(false);
  const [bookCache, setBookCache] = useState({});
  // A book link (?issue=&ask=) writes its own opener below, so ?about= only
  // prefills when no ask kind came with it.
  const [body, setBody] = useState(() =>
    about && !askKind ? `Hi! I'm interested in your ${about.slice(0, 200)}. Would you take an offer?` : ""
  );
  // Reaction rows for the newest messages. reactionsOn turns off the
  // reaction controls if the table can't be read (before migration 0117).
  const [reactions, setReactions] = useState([]);
  const [reactionsOn, setReactionsOn] = useState(true);
  // The open emoji picker: "composer" (insert into the message) or a
  // message id (react to it). barFor: the message whose toolbar
  // (reactions, reply, edit, copy) was opened on purpose, by a tap, click or
  // Enter. With a mouse the toolbar also shows on hover, Slack style, through
  // CSS :hover only (focus-within kept it hanging, Tony 2026-11-24). It
  // closes after any action, on a click elsewhere, or on Escape.
  const [pickerFor, setPickerFor] = useState(null);
  const [barFor, setBarFor] = useState(null);
  // The message being answered: { id, snippet, mine }. Sent as a quote in
  // front of the reply (src/lib/messageQuote.js).
  const [replyTo, setReplyTo] = useState(null);
  // The message being edited: { id, quote }. A reply keeps its quote.
  const [editing, setEditing] = useState(null);
  const [editsOn, setEditsOn] = useState(true);
  // The clock for the 15-minute edit window, ticking twice a minute so Edit
  // disappears on time without a click.
  const [now, setNow] = useState(() => clockNow());
  useEffect(() => {
    const timer = setInterval(() => setNow(clockNow()), 30000);
    return () => clearInterval(timer);
  }, []);
  // The first message you hadn't read when the thread opened ("New" line,
  // like Slack). undefined until the first load decides it.
  const [newMarker, setNewMarker] = useState(undefined);
  // Header menu (Block, Report).
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(null);
  // Opening a different conversation can reuse this component, so swap to
  // that thread's cached state during render instead of briefly showing the
  // previous person's messages.
  const [shownUsername, setShownUsername] = useState(username);
  if (shownUsername !== username) {
    setShownUsername(username);
    const p = user ? inboxCache(user.id).profiles.get(username) ?? null : null;
    setOtherProfile(p);
    setMessages(p ? inboxCache(user.id).messages.get(p.id) ?? null : null);
    setReactions([]);
    setPickerFor(null);
    setBarFor(null);
    setReplyTo(null);
    setEditing(null);
    setNewMarker(undefined);
    setMenuOpen(false);
  }
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [isBlocked, setIsBlocked] = useState(false);
  const [confirmingBlock, setConfirmingBlock] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  const scrollerRef = useRef(null);
  const textareaRef = useRef(null);
  // Grow the message box with what's typed, up to its max-height (CSS), and
  // only show a scrollbar past that. A fixed one-line box with border-box
  // sizing overflowed by a couple of pixels, so an empty box showed a bar.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const max = parseFloat(getComputedStyle(el).maxHeight) || 180;
    const next = Math.min(el.scrollHeight + 2, max);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight + 2 > max ? "auto" : "hidden";
  }, [body]);
  // :shortcode autocomplete in the composer.
  const [caret, setCaret] = useState(0);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [suggestDismissedAt, setSuggestDismissedAt] = useState(null);
  const shortcode = shortcodeQueryAt(body, caret);
  const suggestions = shortcode && suggestDismissedAt !== shortcode.start ? searchEmoji(shortcode.query, 6) : [];
  const reactionsByMessage = useMemo(() => {
    const byId = new Map();
    for (const row of reactions) {
      if (!byId.has(row.message_id)) byId.set(row.message_id, []);
      byId.get(row.message_id).push(row);
    }
    return byId;
  }, [reactions]);
  // Only your latest message carries Sending / Delivered / Read, the way
  // phone messaging does. The 10s poll refreshes read_at, so Read appears
  // within seconds of the other collector opening the thread.
  const lastMineId = useMemo(() => {
    if (!user || !messages) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.sender_id === user.id && !m.is_system) return m.id;
    }
    return null;
  }, [messages, user]);

  const prefilledIssue = useRef(null);

  useEffect(() => {
    const messageIds = (messages ?? []).flatMap((message) => [Number(message.gcd_issue_id), ...(message.is_system ? [] : linkedIssueIds(message.body))]).filter((id) => Number.isInteger(id) && id > 0);
    if (Number.isInteger(issueParam) && issueParam > 0) messageIds.push(issueParam);
    const missing = [...new Set(messageIds)].filter((id) => !bookCache[id]);
    if (!missing.length) return;
    let cancelled = false;
    fetch(`/api/issues/context?ids=${missing.join(",")}`)
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then(({ issues }) => {
        if (cancelled) return;
        const additions = Object.fromEntries((issues ?? []).map((book) => [book.gcd_issue_id, book]));
        setBookCache((current) => ({ ...current, ...additions }));
        if (!contextRemoved && issueParam && additions[issueParam]) setAttachedBook(additions[issueParam]);
      })
      .catch(() => { if (!cancelled && issueParam) setError("Could not attach that book."); });
    return () => { cancelled = true; };
  }, [messages, issueParam, bookCache, attachedBook, contextRemoved]);

  useEffect(() => {
    const book = bookCache[issueParam];
    if (!book || !askKind || body || prefilledIssue.current === issueParam) return;
    const name = `${book.series_title}${issueNumberSuffix(book.issue_number)}`;
    const text = askKind === "sell"
      ? `Hi! Would you consider selling or trading your copy of ${name}?`
      : askKind === "have"
        ? `Hi! I have ${name}, which is on your wantlist. Interested?`
        : `Hi! I'm looking for ${name}. Do you have a copy?`;
    prefilledIssue.current = issueParam;
    setBody(text);
  }, [askKind, body, bookCache, issueParam]);

  const contextBook = contextRemoved ? null : (attachedBook ?? bookCache[issueParam] ?? null);

  // Resolve the other user by username.
  useEffect(() => {
    // Start as soon as we know who's signed in (AuthContext's `loading`
    // also waits on the profile row, which this lookup doesn't need).
    if (!user) {
      if (authLoading) return;
      // Come back here after signing in, so a buyer who tapped "Make an
      // offer" signed out lands on the pre-filled message.
      router.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      return;
    }

    // Fast-path: self-message check happens client-side against our own
    // cached profile, before any DB roundtrip. Avoids hanging on profiles-
    // table RLS if our own session is slow to authorize.
    if (myProfile?.username && username === myProfile.username) {
      setError("You can't message yourself.");
      setOtherProfile(null);
      return;
    }

    const cached = inboxCache(user.id).profiles.get(username);
    if (cached && cached.id !== user.id) {
      setOtherProfile(cached);
      return;
    }

    let cancelled = false;
    let timeoutId = null;

    (async () => {
      const supabase = getSupabaseClient();

      // Hard timeout — RLS on profiles can stall the request indefinitely
      // if session resolution is slow. Surfacing an error is better than a
      // permanent "Loading…".
      const lookup = supabase
        .from("profiles")
        .select("id, username, display_name, avatar_url, avatar_key")
        .eq("username", username)
        .maybeSingle();

      const result = await Promise.race([
        lookup,
        new Promise((resolve) => {
          timeoutId = setTimeout(
            () => resolve({ data: null, error: { message: "Profile lookup timed out." } }),
            8000
          );
        }),
      ]);

      if (cancelled) return;
      const { data, error: pErr } = result || {};
      if (pErr || !data) {
        setError(pErr?.message || "Couldn't find that user.");
        setOtherProfile(null);
        return;
      }
      if (data.id === user.id) {
        setError("You can't message yourself.");
        setOtherProfile(null);
        return;
      }
      inboxCache(user.id).profiles.set(username, data);
      setOtherProfile(data);
    })();
    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [username, user, myProfile?.username, authLoading, router]);

  // Load + subscribe to messages once we know who the other party is.
  useEffect(() => {
    if (!user || !otherProfile) return;

    const supabase = getSupabaseClient();
    let cancelled = false;
    let channel = null;
    let pollInterval = null;

    let withEdits = true;
    async function load() {
      const thread = (columns) => supabase
        .from("messages")
        .select(columns)
        .or(
          `and(sender_id.eq.${user.id},recipient_id.eq.${otherProfile.id}),` +
            `and(sender_id.eq.${otherProfile.id},recipient_id.eq.${user.id})`
        )
        .order("created_at", { ascending: true })
        .limit(500);
      let { data, error: mErr } = await thread(withEdits ? MESSAGE_SELECT_EDITS : MESSAGE_SELECT);
      if (mErr?.code === "42703" && withEdits) {
        withEdits = false;
        if (!cancelled) setEditsOn(false);
        ({ data, error: mErr } = await thread(MESSAGE_SELECT));
      }
      if (cancelled) return;
      if (mErr) {
        setError(mErr.message);
        setMessages([]);
        return;
      }
      setMessages(data ?? []);
      setNewMarker((current) => (current === undefined ? firstUnreadId(data ?? [], user.id) : current));
      inboxCache(user.id).messages.set(otherProfile.id, data ?? []);
      latestRows = data ?? [];
      loadReactions(latestRows);

      await markRead(data ?? []);
    }

    // Reactions for the newest messages, 100 ids per request (URL length).
    let latestRows = [];
    async function loadReactions(rows) {
      const ids = rows.filter((m) => !m.is_system && !m.__optimistic).map((m) => m.id).slice(-REACTION_WINDOW);
      if (ids.length === 0) {
        if (!cancelled) setReactions([]);
        return;
      }
      const found = [];
      for (let i = 0; i < ids.length; i += 100) {
        const { data, error: reactionError } = await supabase
          .from("message_reactions")
          .select(REACTION_COLUMNS)
          .in("message_id", ids.slice(i, i + 100));
        if (cancelled) return;
        if (reactionError) {
          setReactionsOn(false);
          return;
        }
        found.push(...(data ?? []));
      }
      setReactionsOn(true);
      setReactions(found);
    }

    // Mark inbound messages read only while the thread is on screen, then
    // tell the header badge and the inbox list right away instead of
    // leaving them stale until their next poll (useUnreadMessageCount).
    async function markRead(rows) {
      if (document.visibilityState !== "visible") return;
      const unreadIds = rows
        .filter((m) => m.recipient_id === user.id && m.read_at == null)
        .map((m) => m.id);
      if (unreadIds.length === 0) return;
      const now = new Date().toISOString();
      const { error: readError } = await supabase.from("messages").update({ read_at: now }).in("id", unreadIds);
      if (readError || cancelled) return;
      const ids = new Set(unreadIds);
      setMessages((prev) => (prev ?? []).map((m) => (ids.has(m.id) ? { ...m, read_at: now } : m)));
      const thread = inboxCache(user.id).threads?.find((t) => t.otherId === otherProfile.id);
      if (thread) thread.unread = 0;
      window.dispatchEvent(new Event(UNREAD_CHANGED_EVENT));
    }

    function onVisible() {
      if (document.visibilityState === "visible") load();
    }
    document.addEventListener("visibilitychange", onVisible);

    load();

    // Realtime subscription — listens for new messages either direction.
    // The RLS policy filters; we still scope client-side for correctness.
    channel = supabase
      .channel(`thread-${user.id}-${otherProfile.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages" },
        (payload) => {
          const m = payload.new;
          const involvesPair =
            (m.sender_id === user.id && m.recipient_id === otherProfile.id) ||
            (m.sender_id === otherProfile.id && m.recipient_id === user.id);
          if (!involvesPair) return;
          if (!latestRows.some((x) => x.id === m.id)) latestRows = [...latestRows, m];
          setMessages((prev) => {
            if (!prev) return [m];
            if (prev.some((x) => x.id === m.id)) return prev;
            return [...prev, m];
          });
          markRead([m]);
        }
      )
      // Edits (and read receipts) arrive as updates to rows already shown.
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "messages" },
        (payload) => {
          const m = payload.new;
          if (!m?.id) return;
          latestRows = latestRows.map((x) => (x.id === m.id ? { ...x, ...m } : x));
          setMessages((prev) => (prev?.some((x) => x.id === m.id) ? prev.map((x) => (x.id === m.id ? { ...x, ...m } : x)) : prev));
        }
      )
      .subscribe();

    // Reactions get their own channel so a problem subscribing to them can't
    // take message delivery down with it. Any change re-reads this thread's
    // reactions (the payload of a delete carries only the key).
    let reactionTimer = null;
    const reactionChannel = supabase
      .channel(`thread-reactions-${user.id}-${otherProfile.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "message_reactions" }, () => {
        clearTimeout(reactionTimer);
        reactionTimer = setTimeout(() => loadReactions(latestRows), 300);
      })
      .subscribe();

    // Polling fallback covers a stalled postgres_changes connection.
    pollInterval = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, 10000);

    return () => {
      cancelled = true;
      clearTimeout(reactionTimer);
      supabase.removeChannel(reactionChannel);
      if (channel) supabase.removeChannel(channel);
      if (pollInterval) clearInterval(pollInterval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, otherProfile]);

  // RLS only exposes blocks created by the viewer, so this does not reveal
  // whether the other member has blocked them.
  useEffect(() => {
    if (!user || !otherProfile) return;
    let cancelled = false;
    const supabase = getSupabaseClient();
    supabase
      .from("user_blocks")
      .select("blocked_id")
      .eq("blocker_id", user.id)
      .eq("blocked_id", otherProfile.id)
      .maybeSingle()
      .then(({ data, error: blockError }) => {
        if (cancelled) return;
        if (blockError) {
          setError(blockError.message);
          return;
        }
        setIsBlocked(Boolean(data));
      });
    return () => {
      cancelled = true;
    };
  }, [user, otherProfile]);

  // Keep the tab cache current with sends and live arrivals too.
  useEffect(() => {
    if (user && otherProfile && messages) inboxCache(user.id).messages.set(otherProfile.id, messages);
  }, [user, otherProfile, messages]);

  // An open action bar closes on a click or tap anywhere outside its own
  // message, and on Escape.
  useEffect(() => {
    if (!barFor) return;
    function onPointerDown(event) {
      if (!event.target.closest?.('[data-bar="open"]')) setBarFor(null);
    }
    function onKeyDown(event) {
      if (event.key === "Escape") setBarFor(null);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [barFor]);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event) {
      if (!event.target.closest?.("[data-thread-menu]")) setMenuOpen(false);
    }
    function onKeyDown(event) {
      if (event.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  // Auto-scroll to bottom on new messages. Book cards and reactions load
  // after the text, so while you're at the bottom it stays pinned there as
  // they fill in (the newest message was hiding under the composer).
  const atBottomRef = useRef(true);
  const threadLoaded = messages !== null;
  useEffect(() => {
    if (!scrollerRef.current) return;
    atBottomRef.current = true;
    scrollerRef.current.scrollTop = scrollerRef.current.scrollHeight;
  }, [messages?.length]);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [bookCache, reactions, messages]);
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    // The sheet growing or the keyboard opening changes the height too.
    const observer = new ResizeObserver(() => { if (atBottomRef.current) el.scrollTop = el.scrollHeight; });
    observer.observe(el);
    return () => observer.disconnect();
  }, [threadLoaded]);
  const trackBottom = () => {
    const el = scrollerRef.current;
    if (el) atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  async function handleSend(e) {
    e.preventDefault();
    if (editing) return saveEdit();
    if (sending || isBlocked) return;
    const typed = replaceShortcodes(body.trim());
    setPickerFor(null);
    if (!typed || !user || !otherProfile) return;
    const reply = replyTo;
    const trimmed = reply ? buildReply(reply.snippet, typed) : typed;
    if (trimmed.length > MAX_BODY) {
      setError(`Message too long (${trimmed.length}/${MAX_BODY}).`);
      return;
    }

    setSending(true);
    setError(null);

    const optimistic = {
      id: `optimistic-${clockNow()}`,
      sender_id: user.id,
      recipient_id: otherProfile.id,
      body: trimmed,
      read_at: null,
      created_at: new Date().toISOString(),
      gcd_issue_id: contextBook?.gcd_issue_id ?? null,
      collection_id: copyParam || null,
      __optimistic: true,
    };

    setBody("");
    setReplyTo(null);
    setMessages((prev) => (prev ? [...prev, optimistic] : [optimistic]));

    let data;
    let sendError = null;
    try {
      const response = await authedFetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: otherProfile.username, body: trimmed, ...(contextBook ? { about: { gcd_issue_id: contextBook.gcd_issue_id, ...(copyParam ? { collection_id: copyParam } : {}) } } : {}) }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) sendError = result.error || "Could not send message.";
      else data = result;
    } catch {
      sendError = "Could not send message.";
    }

    if (sendError) {
      setError(sendError);
      // Roll back the optimistic insert.
      setMessages((prev) => (prev ?? []).filter((m) => m.id !== optimistic.id));
      setBody(typed);
      setReplyTo(reply);
    } else {
      // The book rides on the first message only; later replies are plain.
      if (contextBook) { setAttachedBook(null); setContextRemoved(true); }
      // Replace optimistic with server-truth row.
      setMessages((prev) =>
        (prev ?? []).map((m) => (m.id === optimistic.id ? data : m))
      );
    }
    setSending(false);
  }

  // Add or remove your reaction; the server's list replaces the guess.
  async function toggleReaction(messageId, emoji) {
    if (!user || isBlocked) return;
    setPickerFor(null);
    setBarFor(null);
    const flip = (rows) => toggleReactionRows(rows, { messageId, userId: user.id, emoji });
    setReactions(flip);
    try {
      const response = await authedFetch("/api/messages/reactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message_id: messageId, emoji }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not save that reaction.");
      setReactions((rows) => [...rows.filter((r) => r.message_id !== messageId), ...(result.reactions ?? [])]);
    } catch (reactionError) {
      setReactions(flip);
      setError(reactionError.message);
    }
  }

  // Edit: load your message into the composer; Send saves it in place.
  function startEdit(m) {
    if (!canEditMessage(m, user?.id, clockNow())) return;
    setBarFor(null);
    setPickerFor(null);
    setReplyTo(null);
    const { quote, text } = splitQuote(m.body);
    setEditing({ id: m.id, quote, draft: body });
    setBody(text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  }

  function cancelEdit() {
    setBody(editing?.draft ?? "");
    setEditing(null);
  }

  async function saveEdit() {
    if (sending || isBlocked || !editing) return;
    const typed = replaceShortcodes(body.trim());
    if (!typed) return;
    const next = editing.quote ? buildReply(editing.quote, typed) : typed;
    if (next.length > MAX_BODY) {
      setError(`Message too long (${next.length}/${MAX_BODY}).`);
      return;
    }
    const current = (messages ?? []).find((m) => m.id === editing.id);
    if (current && current.body === next) {
      cancelEdit();
      return;
    }
    setSending(true);
    setError(null);
    try {
      const response = await authedFetch(`/api/messages/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: next }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not save your edit.");
      setMessages((prev) => (prev ?? []).map((m) => (m.id === result.id ? { ...m, ...result } : m)));
      setBody(editing.draft ?? "");
      setEditing(null);
    } catch (editError) {
      setError(editError.message);
    }
    setSending(false);
  }

  // Reply: quote the message above the composer and start typing.
  function startReply(m) {
    setBarFor(null);
    setPickerFor(null);
    setReplyTo({ id: m.id, snippet: quoteSnippet(m.body), mine: m.sender_id === user?.id });
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  // Copy the message text (without any quote it carries).
  async function copyMessage(m) {
    const { text } = splitQuote(m.body);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(m.id);
      setTimeout(() => {
        setCopiedId((current) => (current === m.id ? null : current));
        setBarFor((current) => (current === m.id ? null : current));
      }, 700);
    } catch {
      setBarFor(null);
      setError("Couldn't copy. Select the text and copy it instead.");
    }
  }

  // Put text at the caret (or replace a range) and keep typing from there.
  function insertAtCaret(text, from, to) {
    const el = textareaRef.current;
    const start = from ?? el?.selectionStart ?? body.length;
    const end = to ?? el?.selectionEnd ?? body.length;
    const next = body.slice(0, start) + text + body.slice(end);
    const pos = start + text.length;
    setBody(next);
    setCaret(pos);
    requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(pos, pos);
    });
  }

  function pickSuggestion(entry) {
    if (!shortcode || !entry) return;
    insertAtCaret(`${entry.emoji} `, shortcode.start, shortcode.end);
    setSuggestIndex(0);
  }

  // Typing a whole :code: turns it into the emoji right away, like Slack.
  function handleBodyChange(event) {
    const raw = event.target.value;
    const rawCaret = event.target.selectionStart ?? raw.length;
    const converted = replaceShortcodes(raw);
    if (converted === raw) {
      setBody(raw);
      setCaret(rawCaret);
    } else {
      const before = replaceShortcodes(raw.slice(0, rawCaret));
      setBody(converted);
      setCaret(before.length);
      requestAnimationFrame(() => textareaRef.current?.setSelectionRange(before.length, before.length));
    }
    setSuggestIndex(0);
    setSuggestDismissedAt(null);
  }

  async function handleBlock() {
    if (!user || !otherProfile || blockBusy) return;
    setBlockBusy(true);
    setError(null);
    const supabase = getSupabaseClient();
    const { error: blockError } = await supabase.from("user_blocks").insert({
      blocker_id: user.id,
      blocked_id: otherProfile.id,
    });
    if (blockError) setError(blockError.message);
    else {
      setIsBlocked(true);
      setBody("");
    }
    setConfirmingBlock(false);
    setBlockBusy(false);
  }

  async function handleUnblock() {
    if (!user || !otherProfile || blockBusy) return;
    setBlockBusy(true);
    setError(null);
    const supabase = getSupabaseClient();
    const { error: blockError } = await supabase
      .from("user_blocks")
      .delete()
      .eq("blocker_id", user.id)
      .eq("blocked_id", otherProfile.id);
    if (blockError) setError(blockError.message);
    else setIsBlocked(false);
    setBlockBusy(false);
  }

  const viewClass = `${styles.view} ${variant === "dock" ? styles.viewDock : styles.viewPane}`;
  const backArrow = (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 12H5" />
      <path d="M12 19l-7-7 7-7" />
    </svg>
  );
  const backControl = onBack
    ? <button type="button" className={styles.back} onClick={onBack} aria-label="Back to conversations">{backArrow}</button>
    : <Link href="/inbox" className={styles.back} aria-label="Back to inbox">{backArrow}</Link>;

  if ((!user && authLoading) || (messages === null && !error)) {
    return (
      <section className={viewClass} aria-busy="true">
        <header className={styles.topbar}>
          {backControl}
          <span className={styles.peer}>
            <span className={`${styles.peerAvatar} ${styles.skeleton}`} />
            <span className={styles.peerMeta}><span className={styles.peerName}>@{username}</span></span>
          </span>
        </header>
        <div className={styles.scroller}>
          <div className={styles.loadingRows} aria-label="Loading conversation">
            <span /><span /><span />
          </div>
        </div>
      </section>
    );
  }

  if (error && !otherProfile) {
    return (
      <section className={viewClass}>
        <header className={styles.topbar}>{backControl}</header>
        <div className={styles.scroller}>
          <div className={styles.empty}>
            <p>{error}</p>
            {!onBack && <Link href="/inbox" className="link">Back to inbox</Link>}
          </div>
        </div>
      </section>
    );
  }

  const otherName = otherProfile?.display_name || otherProfile?.username || username;
  const otherHandle = otherProfile?.username || username;
  const myName = myProfile?.display_name || myProfile?.username || "You";
  // Any sent message can be replied to or copied; reactions also need the
  // reactions table (canReact).
  const canAct = (m) => !isBlocked && !m.__optimistic && !m.is_system;
  const canReact = (m) => reactionsOn && canAct(m);
  const canEdit = (m) => editsOn && canAct(m) && canEditMessage(m, user?.id, now);
  // A click that ends a text selection is copying, not opening the bar.
  const toggleBar = (m) => {
    if (!canAct(m)) return;
    if (typeof window !== "undefined" && String(window.getSelection?.() ?? "").trim()) return;
    setNow(clockNow());
    setBarFor((current) => (current === m.id ? null : m.id));
  };
  const smiley = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8" /><path d="M9 9.5h.01M15 9.5h.01" />
    </svg>
  );

  return (
    <section className={viewClass}>
      <header className={styles.topbar}>
        {backControl}
        <Link
          href={`/u/${otherHandle}`}
          className={styles.peer}
          title={`View ${otherName}'s profile`}
        >
          <span className={styles.peerAvatar}>
            <Avatar profile={otherProfile || { username }} />
          </span>
          <span className={styles.peerMeta}>
            <span className={styles.peerName}>{otherName}</span>
            <span className={styles.peerHandle}>@{otherHandle}</span>
          </span>
        </Link>
        <div className={styles.menuWrap} data-thread-menu>
          <button
            type="button"
            className={styles.menuButton}
            onClick={() => { setMenuOpen((open) => !open); setConfirmingBlock(false); }}
            aria-label="Conversation options"
            aria-expanded={menuOpen}
            title="More"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
          </button>
          {menuOpen && (
            <div className={styles.menu} role="menu">
              <Link href={`/u/${otherHandle}`} role="menuitem">View profile</Link>
              {isBlocked ? (
                <button type="button" role="menuitem" onClick={() => { handleUnblock(); setMenuOpen(false); }} disabled={blockBusy}>
                  Unblock @{otherHandle}
                </button>
              ) : confirmingBlock ? (
                <div className={styles.menuConfirm}>
                  <span>Block @{otherHandle}? They won&apos;t be able to message you.</span>
                  <div>
                    <button type="button" className={styles.menuDanger} onClick={() => { handleBlock(); setMenuOpen(false); }} disabled={blockBusy}>Block</button>
                    <button type="button" onClick={() => setConfirmingBlock(false)} disabled={blockBusy}>Cancel</button>
                  </div>
                </div>
              ) : (
                <button type="button" role="menuitem" className={styles.menuDanger} onClick={() => setConfirmingBlock(true)}>
                  Block @{otherHandle}
                </button>
              )}
              {otherProfile && <div className={styles.menuReport}><ReportButton targetType="user" targetId={otherProfile.id} ownerId={otherProfile.id} /></div>}
            </div>
          )}
        </div>
      </header>

      <div className={styles.scroller} ref={scrollerRef} onScroll={trackBottom}>
        {messages && messages.length === 0 && (
          <div className={styles.empty}>
            <span className={styles.emptyAvatar}><Avatar profile={otherProfile || { username }} width={64} /></span>
            <p><strong>{otherName}</strong> <span>@{otherHandle}</span></p>
            <p>This is the start of your conversation. Say hi.</p>
          </div>
        )}
        {messages?.map((m, idx) => {
          const mine = m.sender_id === user.id;
          const status = m.id === lastMineId ? deliveryStatus(m) : null;
          const prev = messages[idx - 1];
          const startsDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
          const startsGroup = startsDay || shouldStartMessageGroup(m, prev);
          const isNew = newMarker && m.id === newMarker;
          const dayLine = startsDay && (
            <div className={styles.dateSeparator}>
              <span>{messageDateLabel(m.created_at)}</span>
            </div>
          );
          const newLine = isNew && (
            <div className={styles.newLine} role="separator" aria-label="New messages"><span>New</span></div>
          );
          if (m.is_system) {
            return (
              <div key={m.id} className={styles.messageBlock}>
                {dayLine}
                {newLine}
                <div className={`${styles.row} ${styles.appRow}`}>
                  <div className={styles.gutter}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img className={styles.appAvatar} src="/favicon/favicon-96x96.png" alt="" width="36" height="36" />
                  </div>
                  <div className={styles.content}>
                    <div className={styles.head}>
                      <strong>ComixCatalog</strong>
                      <span className={styles.appBadge}>Site</span>
                      <time dateTime={m.created_at} title={formatTimestamp(m.created_at)}>{messageTime(m.created_at)}</time>
                    </div>
                    <div className={styles.text}>{m.body}</div>
                    {m.order_id && <Link href={`/orders/${m.order_id}`} className={styles.appLink}>View order</Link>}
                  </div>
                </div>
              </div>
            );
          }
          const { quote, text } = splitQuote(m.body);
          const actionable = canAct(m);
          const barOpen = barFor === m.id;
          const chips = groupReactions(reactionsByMessage.get(m.id), user.id);
          const rowClass = [
            styles.row,
            startsGroup ? "" : styles.rowGrouped,
            mine ? styles.rowMine : styles.rowTheirs,
            m.__optimistic ? styles.rowSending : "",
          ].filter(Boolean).join(" ");
          return (
            <div key={m.id} className={styles.messageBlock}>
              {dayLine}
              {newLine}
              <div className={rowClass} data-bar={barOpen ? "open" : undefined}>
                <div className={styles.gutter}>
                  {startsGroup ? (
                    <Link href={`/u/${mine ? myProfile?.username || "" : otherHandle}`} className={styles.rowAvatar} tabIndex={-1} aria-hidden="true">
                      <Avatar profile={mine ? myProfile || { id: user.id } : otherProfile || { username }} width={36} />
                    </Link>
                  ) : (
                    <time className={styles.gutterTime} dateTime={m.created_at} title={formatTimestamp(m.created_at)}>{messageTime(m.created_at, { short: true })}</time>
                  )}
                </div>
                <div className={styles.content}>
                  {startsGroup && (
                    <div className={styles.head}>
                      <strong>{mine ? myName : otherName}</strong>
                      <time dateTime={m.created_at} title={formatTimestamp(m.created_at)}>{messageTime(m.created_at)}</time>
                    </div>
                  )}
                  <div
                    className={styles.text}
                    {...(actionable
                      ? {
                          role: "button",
                          tabIndex: 0,
                          "aria-expanded": barOpen,
                          "aria-label": `Message options: ${text.slice(0, 80)}`,
                          onClick: () => toggleBar(m),
                          onKeyDown: (event) => {
                            if (event.target !== event.currentTarget) return;
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              toggleBar(m);
                            }
                          },
                        }
                      : {})}
                  >
                    {quote && <span className={styles.quote}>{quote}</span>}
                    <MessageText text={text} styles={styles} />
                    {m.edited_at && <span className={styles.edited} title={`Edited ${formatTimestamp(m.edited_at)}`}> (edited)</span>}
                  </div>
                  {m.gcd_issue_id && bookCache[m.gcd_issue_id] && <BookCard book={bookCache[m.gcd_issue_id]} styles={styles} />}
                  {linkedIssueIds(m.body)
                    .filter((id) => id !== Number(m.gcd_issue_id) && bookCache[id])
                    .map((id) => <BookCard key={id} book={bookCache[id]} styles={styles} />)}
                  {findOffPlatformPaymentTerms(m.body).length > 0 && (
                    <div className={styles.paymentWarning}>{PAYMENT_WARNING}</div>
                  )}
                  {!mine && hasOutsideLink(m.body) && (
                    <div className={styles.linkWarning}>
                      Contains a link to another site. Never pay through a link someone sends you.
                    </div>
                  )}
                  {chips.length > 0 && (
                    <div className={styles.chips}>
                      {chips.map((chip) => {
                        const who = chip.userIds.map((id) => (id === user.id ? "You" : otherName)).join(" and ");
                        return (
                          <button
                            key={chip.emoji}
                            type="button"
                            className={chip.mine ? styles.chipMine : styles.chip}
                            onClick={() => toggleReaction(m.id, chip.emoji)}
                            disabled={!reactionsOn || isBlocked}
                            title={`${who} reacted with :${shortcodeFor(chip.emoji)}:`}
                            aria-pressed={chip.mine}
                          >
                            <span>{chip.emoji}</span>{chip.count > 1 && <small>{chip.count}</small>}
                          </button>
                        );
                      })}
                      {canReact(m) && (
                        <button type="button" className={styles.chipAdd} onClick={() => setPickerFor(m.id)} aria-label="Add reaction" title="Add reaction">
                          {smiley}<span aria-hidden="true">+</span>
                        </button>
                      )}
                    </div>
                  )}
                  {status && (
                    <div className={`${styles.status} ${status.read ? styles.statusRead : ""}`} aria-live="polite">
                      {status.label}
                    </div>
                  )}
                </div>
                {actionable && (
                  <div className={styles.actions} role="toolbar" aria-label="Message actions">
                    {canReact(m) && (
                      <>
                        {QUICK_REACTIONS.map((emoji, i) => (
                          <button key={emoji} type="button" className={i >= 3 ? styles.extraReact : undefined} onClick={() => toggleReaction(m.id, emoji)} aria-label={`React ${shortcodeFor(emoji)}`} title={`:${shortcodeFor(emoji)}:`}>
                            {emoji}
                          </button>
                        ))}
                        <button type="button" className={styles.actionIcon} onClick={() => { setBarFor(null); setPickerFor(m.id); }} aria-label="More reactions" title="More reactions">
                          {smiley}
                        </button>
                        <span className={styles.barDivider} aria-hidden="true" />
                      </>
                    )}
                    <button type="button" className={styles.actionIcon} onClick={() => startReply(m)} aria-label="Reply" title="Reply">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
                      </svg>
                    </button>
                    {canEdit(m) && (
                      <button type="button" className={styles.actionIcon} onClick={() => startEdit(m)} aria-label={`Edit message (${editMinutesLeft(m, now)} min left)`} title={`Edit (${editMinutesLeft(m, now)} min left)`}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                        </svg>
                      </button>
                    )}
                    <button type="button" className={styles.actionIcon} onClick={() => copyMessage(m)} aria-label={copiedId === m.id ? "Copied" : "Copy text"} title={copiedId === m.id ? "Copied" : "Copy text"}>
                      {copiedId === m.id ? (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                      ) : (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
                        </svg>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {error && <div className={styles.errorBanner}>{error}</div>}

      {isBlocked && (
        <div className={styles.blockNotice}>
          You blocked @{otherHandle}. They can&apos;t message you.
        </div>
      )}

      <form onSubmit={handleSend} className={styles.composer}>
        {editing && (
          <div className={styles.replying}>
            <div className={styles.replyingText}>
              <span>Editing your message</span>
              <q>Enter saves. Esc cancels.</q>
            </div>
            <button type="button" onClick={cancelEdit} aria-label="Cancel edit" title="Cancel edit">×</button>
          </div>
        )}
        {replyTo && (
          <div className={styles.replying}>
            <div className={styles.replyingText}>
              <span>Replying to {replyTo.mine ? "yourself" : otherName}</span>
              <q>{replyTo.snippet}</q>
            </div>
            <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply" title="Cancel reply">×</button>
          </div>
        )}
        {contextBook && !editing && <div className={styles.aboutBook}><BookCard book={contextBook} styles={styles} label="About this book" /><button type="button" onClick={() => { setAttachedBook(null); setContextRemoved(true); }} aria-label="Remove book">×</button></div>}
        {pickerFor && (
          <EmojiPicker
            title={pickerFor === "composer" ? null : "React to message"}
            onPick={(emoji) => {
              if (pickerFor === "composer") { insertAtCaret(emoji); setPickerFor(null); }
              else toggleReaction(pickerFor, emoji);
            }}
            onClose={() => setPickerFor(null)}
          />
        )}
        {suggestions.length > 0 && (
          <ul className={styles.suggest} role="listbox" aria-label="Emoji suggestions">
            {suggestions.map((entry, i) => (
              <li key={entry.emoji} role="option" aria-selected={i === suggestIndex}>
                <button
                  type="button"
                  className={i === suggestIndex ? styles.suggestActive : undefined}
                  onMouseDown={(event) => { event.preventDefault(); pickSuggestion(entry); }}
                >
                  <span>{entry.emoji}</span>:{entry.name}:
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className={`${styles.box} ${editing ? styles.boxEditing : ""}`}>
          <textarea
            ref={textareaRef}
            className={styles.composerInput}
            placeholder={isBlocked ? "You blocked this collector" : `Message ${otherName}`}
            value={body}
            onChange={handleBodyChange}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            rows={1}
            maxLength={MAX_BODY}
            disabled={isBlocked}
            onKeyDown={(e) => {
              if (suggestions.length > 0) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  setSuggestIndex((i) => (i + step + suggestions.length) % suggestions.length);
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  pickSuggestion(suggestions[suggestIndex] ?? suggestions[0]);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setSuggestDismissedAt(shortcode.start);
                  return;
                }
              }
              if (e.key === "Escape" && editing) {
                e.preventDefault();
                cancelEdit();
                return;
              }
              if (e.key === "Escape" && replyTo) {
                e.preventDefault();
                setReplyTo(null);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend(e);
                return;
              }
              // Slack: Up in an empty box edits your last message.
              if (e.key === "ArrowUp" && !body && !editing && editsOn) {
                const last = [...(messages ?? [])].reverse().find((m) => m.sender_id === user?.id && !m.is_system);
                if (last && canEdit(last)) {
                  e.preventDefault();
                  startEdit(last);
                }
              }
            }}
          />
          <div className={styles.boxBar}>
            <button
              type="button"
              className={styles.emojiButton}
              onClick={() => setPickerFor((current) => (current === "composer" ? null : "composer"))}
              disabled={isBlocked}
              aria-label="Add emoji"
              aria-expanded={pickerFor === "composer"}
              title="Emoji (or type :name)"
            >
              {smiley}
            </button>
            <span className={styles.hint}>
              {body ? <><kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line</> : editsOn ? <><kbd>↑</kbd> edits your last message</> : null}
            </span>
            <button
              type="submit"
              className={styles.send}
              disabled={sending || isBlocked || !body.trim()}
              aria-label={editing ? "Save edit" : "Send message"}
              title={editing ? "Save (Enter)" : "Send (Enter)"}
            >
              {sending ? (
                <span className={styles.spinner} aria-hidden="true" />
              ) : editing ? (
                <span className={styles.sendLabel}>Save</span>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M22 2L11 13" />
                  <path d="M22 2l-7 20-4-9-9-4 20-7z" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </form>
    </section>
  );
}

// Message text with its links made clickable: ours open in place (the chat
// dock stays open), anything else in a new tab. A click on a link doesn't
// open the message's action bar.
function MessageText({ text, styles }) {
  return messageParts(text).map((part, i) => {
    if (part.type === "text") return <span key={i}>{part.text}</span>;
    const stop = (event) => event.stopPropagation();
    return part.internal
      ? <Link key={i} href={part.href} className={styles.msgLink} onClick={stop}>{part.text}</Link>
      : <a key={i} href={part.href} className={styles.msgLink} target="_blank" rel="noopener noreferrer nofollow ugc" onClick={stop}>{part.text}</a>;
  });
}

function BookCard({ book, styles, label }) {
  return <Link href={`/issue/gcd-${book.gcd_issue_id}`} className={styles.bookCard}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {book.cover && <img src={book.cover} alt="" width="36" height="54" />}
    <span>{label && <small>{label}</small>}<strong>{book.series_title}{issueNumberSuffix(book.issue_number)}</strong>{book.year && <em>{book.year}</em>}</span>
  </Link>;
}
