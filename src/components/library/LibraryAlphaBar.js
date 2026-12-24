"use client";

// # A B C ... Z across the top of the books. A letter jumps to the first
// book filed under it (a leading "The" is ignored) without filtering
// anything out; letters with no books are greyed out. Only meaningful when
// the list is sorted by title, so the page shows it only then.

import { useEffect, useRef, useState } from "react";
import { JUMP_LETTERS } from "@/lib/libraryFilters";

export default function LibraryAlphaBar({ available, onJump, current }) {
  const rail = useRef(null);
  // Pin just under the sticky site header, whose height differs by screen.
  useEffect(() => {
    const measure = () => {
      const header = document.querySelector(".site-header");
      const height = header ? Math.round(header.getBoundingClientRect().height) : 64;
      rail.current?.style.setProperty("--rail-top", `${height}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const [scrubbing, setScrubbing] = useState(false);
  const [bubble, setBubble] = useState("");
  const lastJump = useRef(0);
  function letterAt(event) {
    const rect = rail.current?.getBoundingClientRect();
    if (!rect) return null;
    const index = Math.max(0, Math.min(JUMP_LETTERS.length - 1, Math.floor(((event.clientY - rect.top) / rect.height) * JUMP_LETTERS.length)));
    return JUMP_LETTERS[index];
  }
  function scrub(event) {
    const letter = letterAt(event);
    if (!letter || !available.has(letter)) return;
    setBubble(letter);
    if (Date.now() - lastJump.current > 80) {
      lastJump.current = Date.now();
      onJump(letter);
    }
  }
  return (
    <nav ref={rail} className="library-alpha-bar" aria-label="Jump to letter" onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); setScrubbing(true); scrub(event); }} onPointerMove={(event) => { if (scrubbing) scrub(event); }} onPointerUp={() => { setScrubbing(false); setBubble(""); }} onPointerCancel={() => { setScrubbing(false); setBubble(""); }}>
      {JUMP_LETTERS.map((letter) => {
        const has = available.has(letter);
        return (
          <button
            key={letter}
            type="button"
            className={`library-alpha-letter ${current === letter ? "is-current" : ""}`}
            disabled={!has}
            onClick={() => onJump(letter)}
            aria-label={letter === "#" ? "Numbers and symbols" : `Jump to ${letter}`}
          >
            {letter}
          </button>
        );
      })}
      {scrubbing && bubble && <span className="library-alpha-bubble" aria-hidden="true">{bubble}</span>}
    </nav>
  );
}
