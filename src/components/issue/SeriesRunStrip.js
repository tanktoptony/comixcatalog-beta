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
export default function SeriesRunStrip({ seriesId, seriesTitle, seriesYear, currentId, issueNumber }) {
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

  return (
    <section className="run-strip" aria-label={`Browse the ${seriesTitle || "series"} run`}>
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
                title={`${seriesTitle || ""} ${label}${item.year ? ` (${item.year})` : ""}`.trim()}
              >
                <span className="run-strip-cover">
                  {item.cover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.cover} alt="" loading="lazy" decoding="async" />
                  ) : (
                    <span className="run-strip-blank" aria-hidden="true">{label}</span>
                  )}
                  {isCurrent && <span className="run-strip-here">You&rsquo;re here</span>}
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
  );
}
