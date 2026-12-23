"use client";

// Export, import and the everything-at-once actions under one Tools button
// (Dec 22, 2026). The header used to carry up to five of these as separate
// buttons next to "Scan a cover".

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

export default function LibraryToolsMenu({ groups, busyText = "" }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    function onDown(event) {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false);
    }
    function onKey(event) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const visible = groups
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.hidden) }))
    .filter((group) => group.items.length);

  return (
    <div className="library-tools" ref={wrapRef}>
      <button
        type="button"
        className="library-secondary-btn library-tools-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Tools <span aria-hidden="true">▾</span>
      </button>
      {busyText && <span className="library-tools-busy" role="status">{busyText}</span>}
      {open && (
        <div className="library-tools-menu" role="menu">
          {visible.map((group) => (
            <div key={group.label} className="library-tools-group">
              <div className="library-tools-label">{group.label}</div>
              {group.items.map((item) =>
                item.href ? (
                  <Link key={item.label} href={item.href} role="menuitem" className="library-tools-item" onClick={() => setOpen(false)}>
                    {item.label}
                  </Link>
                ) : (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    className="library-tools-item"
                    disabled={item.busy}
                    title={item.title}
                    onClick={() => { setOpen(false); item.onClick(); }}
                  >
                    {item.busy ? item.busyLabel || "Working..." : item.label}
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
