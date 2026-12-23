"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { issueNumberText } from "@/lib/issueNumberLabel";
import { runIndexForNumber, runIndexOf } from "@/lib/seriesRun";

// "#1" for "1 [Cover A]", "No #" for an unnumbered book.
function tileLabel(n) {
  return issueNumberText(String(n ?? "").replace(/\s*\[[^\]]*\]$/, "")) || "No #";
}

// Browse the run: every issue of the series as a cover strip you can swipe,
// scrub with the slider, or jump to by number. Data from
// /api/series/<id>/run (src/lib/seriesRun.js). Hidden until it loads, and for
// a series with only one book.
//
// `sticky` (the issue page, Dec 22, 2026, mr_o_bil: "keep it at the top while
// I scroll"): the strip sits at the top of the page and, once scrolled past,
// pins to the top of the window as one slim row of covers. `ownedIds` and
// `wantIds` are the viewer's library keys ("gcd-<id>"); a tile they own gets a
// check, a wanted one a dot. Copies filed under a variant edition's own id
// don't mark the base tile (the run only knows base ids).
export default function SeriesRunStrip({ seriesId, seriesTitle, seriesYear, currentId, issueNumber, sticky = false, ownedIds = null, wantIds = null }) {
  const [issues, setIssues] = useState(null);
  const [focus, setFocus] = useState(0);
  const [jump, setJump] = useState("");
  const [jumpMiss, setJumpMiss] = useState(false);
  const scrollRef = useRef(null);
  const tileRefs = useRef([]);
  const frame = useRef(0);
  // After a jump or a slide the strip is where we put it; scroll-snap and
  // the run's ends can leave a different tile in the middle, so the slider
  // only follows the strip once the member swipes, wheels or drags it.
  const followScroll = useRef(false);
  const holdFocus = () => {
    followScroll.current = false;
  };
  const userScrolls = () => {
    followScroll.current = true;
  };
  const [edges, setEdges] = useState({ left: false, right: false });
  const sentinelRef = useRef(null);
  const slotRef = useRef(null);
  // While pinned the strip is position: fixed over the slot it left, and the
  // slot keeps the full strip's height so nothing below it jumps.
  const [pin, setPin] = useState(null);
  const stuck = Boolean(pin);

  useEffect(() => {
    if (!seriesId) return undefined;
    let cancelled = false;
    fetch(`/api/series/${encodeURIComponent(seriesId)}/run`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!cancelled) setIssues(Array.isArray(body?.issues) ? body.issues : []);
      })
      .catch(() => {
        if (!cancelled) setIssues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [seriesId]);

  const currentIndex = useMemo(
    () => (issues ? runIndexOf(issues, { id: currentId, issueNumber }) : -1),
    [issues, currentId, issueNumber]
  );

  const updateEdges = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  // Put a tile in the middle of the strip.
  const centerOn = useCallback((index, behavior = "smooth") => {
    const el = scrollRef.current;
    const tile = tileRefs.current[index];
    if (!el || !tile) return;
    const left = tile.offsetLeft - (el.clientWidth - tile.offsetWidth) / 2;
    el.scrollTo({ left: Math.max(0, left), behavior });
  }, []);

  // Land on this issue when the run arrives (or the page moves to another
  // issue of the same series).
  useEffect(() => {
    if (!issues?.length) return;
    const start = currentIndex >= 0 ? currentIndex : 0;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFocus(start);
    holdFocus();
    centerOn(start, "auto");
    updateEdges();
  }, [issues, currentIndex, centerOn, updateEdges]);

  // Swiping the strip moves the slider to whichever tile is in the middle.
  const onScroll = useCallback(() => {
    if (frame.current) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = 0;
      const el = scrollRef.current;
      if (!el) return;
      updateEdges();
      if (!followScroll.current) return;
      const middle = el.scrollLeft + el.clientWidth / 2;
      let best = 0;
      let bestGap = Infinity;
      tileRefs.current.forEach((tile, index) => {
        if (!tile) return;
        const gap = Math.abs(tile.offsetLeft + tile.offsetWidth / 2 - middle);
        if (gap < bestGap) {
          best = index;
          bestGap = gap;
        }
      });
      setFocus(best);
    });
  }, [updateEdges]);

  useEffect(() => () => window.cancelAnimationFrame(frame.current), []);

  // Pinned once the spot it started in has scrolled off the top.
  const ready = Boolean(issues && issues.length >= 2);
  useEffect(() => {
    if (!sticky || !ready) return undefined;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return undefined;
    // The site header sticks to the top of the window too; pin just under it.
    const headerHeight = () => {
      const header = document.querySelector(".site-header");
      return header ? Math.max(0, Math.round(header.getBoundingClientRect().height)) : 0;
    };
    const measure = () => {
      const slot = slotRef.current;
      if (!slot) return null;
      const rect = slot.getBoundingClientRect();
      return { left: rect.left, width: rect.width, top: headerHeight() };
    };
    let observer = null;
    const watch = () => {
      observer?.disconnect();
      const top = headerHeight();
      observer = new IntersectionObserver(
        ([entry]) => {
          if (!entry.isIntersecting && entry.boundingClientRect.top < top) {
            const box = measure();
            if (box) setPin((prev) => prev ?? { h: slotRef.current.offsetHeight, ...box });
          } else {
            setPin(null);
          }
        },
        { threshold: 0, rootMargin: `-${top}px 0px 0px 0px` }
      );
      observer.observe(node);
    };
    watch();
    const onResize = () => {
      setPin((prev) => (prev ? { ...prev, ...measure() } : prev));
      watch();
    };
    window.addEventListener("resize", onResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [sticky, ready]);

  // The slim pinned row has smaller tiles, so put this issue back in the middle.
  useEffect(() => {
    if (!sticky || !ready) return;
    holdFocus();
    centerOn(currentIndex >= 0 ? currentIndex : 0, "auto");
    updateEdges();
  }, [stuck, sticky, ready, currentIndex, centerOn, updateEdges]);

  if (!issues || issues.length < 2) return null;

  const focused = issues[Math.min(focus, issues.length - 1)];
  const last = issues.length - 1;

  function page(direction) {
    const el = scrollRef.current;
    if (!el) return;
    userScrolls();
    el.scrollBy({ left: direction * el.clientWidth * 0.85, behavior: "smooth" });
  }

  function onScrub(event) {
    const index = Number(event.target.value);
    setFocus(index);
    holdFocus();
    centerOn(index, "auto");
  }

  function onJump(event) {
    event.preventDefault();
    const index = runIndexForNumber(issues, jump);
    if (index < 0) {
      setJumpMiss(true);
      return;
    }
    setJumpMiss(false);
    setFocus(index);
    holdFocus();
    centerOn(index);
    tileRefs.current[index]?.focus({ preventScroll: true });
  }

  const owned = (item) => Boolean(ownedIds?.has?.(item.id));
  const wanted = (item) => !owned(item) && Boolean(wantIds?.has?.(item.id));

  return (
    <div ref={slotRef} className={`run-strip-slot${sticky ? " is-top" : ""}`} style={pin ? { minHeight: pin.h } : undefined}>
    {sticky && <div ref={sentinelRef} className="run-strip-sentinel" aria-hidden="true" />}
    <section
      className={`run-strip${sticky ? " is-top" : ""}${stuck ? " is-stuck" : ""}`}
      style={pin ? { top: pin.top, left: pin.left, width: pin.width } : undefined}
      aria-label={`Browse the ${seriesTitle || "series"} run`}
    >
      <header className="run-strip-head">
        <div className="run-strip-title">
          <span className="run-strip-kicker">Browse the run</span>
          <h2>
            {seriesTitle}
            {seriesYear ? <small> ({seriesYear})</small> : null}
          </h2>
        </div>
        <div className="run-strip-tools">
          <form className="run-strip-jump" onSubmit={onJump} role="search">
            <label htmlFor="run-strip-jump-input">Go to #</label>
            <input
              id="run-strip-jump-input"
              value={jump}
              onChange={(event) => {
                setJump(event.target.value);
                setJumpMiss(false);
              }}
              inputMode="numeric"
              autoComplete="off"
              placeholder={issues[0]?.n || "1"}
              aria-invalid={jumpMiss || undefined}
              maxLength={12}
            />
            <button type="submit">Go</button>
          </form>
          <Link className="run-strip-all" href={`/series/${seriesId}`}>
            All {issues.length} issues
          </Link>
        </div>
      </header>
      {jumpMiss && <p className="run-strip-miss" role="status">No issue numbered &ldquo;{jump}&rdquo; in this run.</p>}

      <div className={`run-strip-frame${edges.left ? " has-left" : ""}${edges.right ? " has-right" : ""}`}>
        <button type="button" className="run-strip-arrow is-prev" onClick={() => page(-1)} disabled={!edges.left} aria-label="Earlier issues">
          <span aria-hidden="true">‹</span>
        </button>
        <div
          className="run-strip-scroll"
          ref={scrollRef}
          onScroll={onScroll}
          onWheel={userScrolls}
          onTouchStart={userScrolls}
          onPointerDown={userScrolls}
          onKeyDown={userScrolls}
        >
          {issues.map((item, index) => {
            const isCurrent = index === currentIndex;
            const label = tileLabel(item.n);
            const isOwned = owned(item);
            const isWanted = wanted(item);
            return (
              <Link
                key={item.id}
                ref={(node) => {
                  tileRefs.current[index] = node;
                }}
                href={`/issue/${item.id}`}
                prefetch={false}
                className={`run-strip-tile${isCurrent ? " is-current" : ""}${index === focus && !isCurrent ? " is-focus" : ""}`}
                aria-current={isCurrent ? "page" : undefined}
                title={`${seriesTitle || ""} ${label}${item.year ? ` (${item.year})` : ""}${isOwned ? ", in your collection" : isWanted ? ", on your wantlist" : ""}`.trim()}
              >
                <span className="run-strip-cover">
                  {item.cover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.cover} alt="" loading="lazy" decoding="async" />
                  ) : (
                    <span className="run-strip-blank" aria-hidden="true">{label}</span>
                  )}
                  {isCurrent && <span className="run-strip-here">You&rsquo;re here</span>}
                  {isOwned && <span className="run-strip-owned"><span aria-hidden="true">✓</span><span className="sr-only">In your collection</span></span>}
                  {isWanted && <span className="run-strip-wanted"><span className="sr-only">On your wantlist</span></span>}
                </span>
                <strong>{label}</strong>
                <span className="run-strip-year">{item.year || " "}</span>
              </Link>
            );
          })}
        </div>
        <button type="button" className="run-strip-arrow is-next" onClick={() => page(1)} disabled={!edges.right} aria-label="Later issues">
          <span aria-hidden="true">›</span>
        </button>
      </div>

      <div className="run-strip-scrubber">
        <span className="run-strip-end">{tileLabel(issues[0].n)}</span>
        <input
          type="range"
          min={0}
          max={last}
          step={1}
          value={Math.min(focus, last)}
          onChange={onScrub}
          aria-label="Slide through the run"
          aria-valuetext={`${tileLabel(focused.n)}${focused.year ? `, ${focused.year}` : ""}`}
          style={{ "--run-fill": `${last ? (Math.min(focus, last) / last) * 100 : 0}%` }}
        />
        <span className="run-strip-end">{tileLabel(issues[last].n)}</span>
      </div>
    </section>
    </div>
  );
}
