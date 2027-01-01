"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import GradeEditor, { GradeBadge } from "@/components/GradeEditor";
import MarkSoldButton from "@/components/MarkSoldButton";
import { boxTitle } from "@/lib/boxes";
import { coverThumb } from "@/lib/coverThumb";
import { issueNumberSuffix } from "@/lib/issueNumberLabel";
import LibraryValueBits from "@/components/library/LibraryValueBits";

export function LibraryBoxMoveControl({ item, boxes, onMove }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!boxes) return null;
  return (
    <span className="box-move-control">
      <label>Box <select value={item.box_id || "none"} disabled={busy} onChange={async (event) => {
        const value = event.target.value;
        if (value === "new") { window.location.href = "/library/boxes?new=1"; return; }
        setBusy(true); setError("");
        try { await onMove(item.id, value === "none" ? null : value); }
        catch (err) { setError(err.message || "Could not move book."); }
        finally { setBusy(false); }
      }}>
        <option value="none">No box</option>
        {boxes.map((box) => <option key={box.id} value={box.id}>{boxTitle(box)}</option>)}
        <option value="new">New box...</option>
      </select></label>
      {error && <small className="box-inline-error">{error}</small>}
    </span>
  );
}

export default function LibraryBookDetails({
  item, comic, grade, marketValue, isPublicPreview, boxes, userId,
  onClose, onPrevious, onNext, hasPrevious, hasNext, onVersionChange, onSave,
  onMove, onToggleForSale, onOpenListing, onSold, onUnlink, onLink,
  getHref, canonicalCover, shareCover, unlinkedNotice,
  cover, boxChip, listingPriceCents, marketplaceAllowed = true,
}) {
  const closeButton = useRef(null);
  // Focus goes into the drawer when it opens and back to the tile that
  // opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement;
    return () => { if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus(); };
  }, []);
  useEffect(() => {
    closeButton.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft" && hasPrevious) onPrevious();
      if (event.key === "ArrowRight" && hasNext) onNext();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener("keydown", onKeyDown); };
  }, [onClose, onPrevious, onNext, hasPrevious, hasNext]);

  const displayCover = cover || comic.cover || "/fallback-cover.png";
  return (
    <div className="library-details-layer" role="presentation">
      <button type="button" className="library-details-backdrop" aria-label="Close details" onClick={onClose} />
      <aside className="library-details-drawer" role="dialog" aria-modal="true" aria-label="Book details">
        <div className="library-details-head">
          <button ref={closeButton} type="button" className="library-details-close" onClick={onClose} aria-label="Close details">×</button>
          <div className="library-details-nav">
            <button type="button" onClick={onPrevious} disabled={!hasPrevious} aria-label="Previous book">‹</button>
            <button type="button" onClick={onNext} disabled={!hasNext} aria-label="Next book">›</button>
          </div>
        </div>
        <div className="library-details-content">
          <img className="library-details-cover" src={coverThumb(displayCover)} alt={comic.title} />
          <h2>{comic.title}{issueNumberSuffix(comic.issueNumber)}</h2>
          <p className="library-details-subtitle">{[comic.year || "Unknown year", comic.publisher || "Unknown publisher", item.variant_label, item.copy_number > 1 ? `Copy ${item.copy_number}` : null].filter(Boolean).join(" · ")}</p>
          <Link className="library-details-issue-link" href={getHref(item, comic)}>View issue page →</Link>
          {boxChip}
          {(isPublicPreview || !(item.status === "owned" || item.status === "for_sale")) && <GradeBadge grade={grade.grade_numeric} company={grade.slab_company} condition={grade.condition} />}
          <div className="library-list-meta library-details-values"><LibraryValueBits liveGrade={grade} mv={marketValue} /></div>
          {unlinkedNotice}
          {!isPublicPreview && (item.status === "owned" || item.status === "for_sale") && <>
            <GradeEditor collectionId={item.id} initialData={grade} canonicalCover={canonicalCover} releaseYear={comic.year || null} gcdIssueId={item.gcd_issue_id ?? null} shareCover={shareCover} onVersionChange={onVersionChange} onSave={onSave} />
            <LibraryBoxMoveControl item={item} boxes={boxes} onMove={onMove} />
            <div className="library-details-actions">
              {item.status === "for_sale" && <button type="button" className="library-row-btn is-primary" onClick={onOpenListing}>{listingPriceCents != null ? `Listed at $${(listingPriceCents / 100).toLocaleString("en-US", { minimumFractionDigits: listingPriceCents % 100 ? 2 : 0 })}` : "Add a price"}</button>}
              {item.status === "for_sale" && <MarkSoldButton collectionItemId={item.id} ownerId={userId} onRecorded={onSold} />}
              {(item.status === "for_sale" || marketplaceAllowed) ? <button type="button" className={`library-row-btn${item.status === "for_sale" ? "" : " is-primary"}`} onClick={onToggleForSale}>{item.status === "for_sale" ? "Take off sale" : "Mark for sale"}</button> : <span className="library-select-note">Selling is open to approved members while the marketplace grows.</span>}
              {item.gcd_issue_id != null && <button type="button" className="library-row-btn is-quiet" onClick={onUnlink}>Unlink</button>}
              {onLink}
            </div>
          </>}
        </div>
      </aside>
    </div>
  );
}
