"use client";

// # A B C ... Z across the top of the books. A letter jumps to the first
// book filed under it (a leading "The" is ignored) without filtering
// anything out; letters with no books are greyed out. Only meaningful when
// the list is sorted by title, so the page shows it only then.

import { JUMP_LETTERS } from "@/lib/libraryFilters";

export default function LibraryAlphaBar({ available, onJump, current }) {
  return (
    <nav className="library-alpha-bar" aria-label="Jump to letter">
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
    </nav>
  );
}
