"use client";

import { useState } from "react";
import { getSupabaseClient } from "@/lib/supabase/client";
import { estimateCoverPrice } from "@/lib/coverPrice";
import { trackEvent } from "@/lib/analytics";
import { authedFetch } from "@/lib/apiClient";
import CopyVersionPicker, { hasRecentSwitch } from "@/components/CopyVersionPicker";
import { CoverPhotoPanel } from "@/components/CoverPhotoShare";

const USER_COVER_UPLOAD_ENABLED = true;

// Types the comic-covers bucket accepts (migration 0094), with the file
// extension the storage policy expects on library/<collection id>.<ext>.
const COVER_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
};

const RAW_CONDITIONS = [
  { value: "", label: "Not set" },
  { value: "Poor", label: "Poor (P)" },
  { value: "Fair", label: "Fair (FA)" },
  { value: "Good", label: "Good (G)" },
  { value: "Very Good", label: "Very Good (VG)" },
  { value: "Fine", label: "Fine (F)" },
  { value: "Very Fine", label: "Very Fine (VF)" },
  { value: "Near Mint", label: "Near Mint (NM)" },
  { value: "Mint", label: "Mint (M)" },
];

const SLAB_COMPANIES = [
  { value: "", label: "None (Raw)" },
  { value: "CGC", label: "CGC" },
  { value: "CBCS", label: "CBCS" },
  { value: "PGX", label: "PGX" },
  { value: "CGC SS", label: "CGC Signature Series" },
];

const CGC_GRADES = [
  0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5,
  5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 9.0,
  9.2, 9.4, 9.6, 9.8, 10.0,
];

// Public cert-lookup pages, confirmed live (2026-08-25) - not deep-linkable
// by cert number for either service (no documented query-string param), so
// this opens the registry's own lookup tool rather than pretending we can
// prefill it. PGX has no confirmed public lookup tool as of this writing;
// omit rather than link somewhere that might not exist.
const CERT_LOOKUP_URLS = {
  CGC: "https://www.cgccomics.com/certlookup/",
  "CGC SS": "https://www.cgccomics.com/certlookup/",
  CBCS: "https://www.cbcscomics.com/",
};

function gradeColor(grade) {
  if (!grade) return "rgba(255,255,255,0.2)";
  if (grade >= 9.6) return "#FFD700";  // gold
  if (grade >= 9.0) return "#4CAF50";  // green
  if (grade >= 7.0) return "#2196F3";  // blue
  if (grade >= 4.0) return "#FF9800";  // orange
  return "#F44336";                     // red
}

function GradeBadge({ grade, company, condition }) {
  if (grade) {
    return (
      <span style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        padding: "3px 10px",
        borderRadius: 999,
        background: gradeColor(grade),
        color: grade >= 9.6 ? "#000" : "#fff",
        fontWeight: 800,
        fontSize: "0.8rem",
        letterSpacing: "0.03em",
      }}>
        {company && <span style={{ opacity: 0.85 }}>{company}</span>}
        {grade.toFixed(1)}
      </span>
    );
  }

  if (condition) {
    return (
      <span style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "3px 10px",
        borderRadius: 999,
        background: "rgba(255,255,255,0.1)",
        color: "rgba(255,255,255,0.8)",
        fontWeight: 600,
        fontSize: "0.8rem",
      }}>
        {condition}
      </span>
    );
  }

  return null;
}

export { GradeBadge };

// gcdIssueId turns on the Version picker (library only; the issue page has
// its own "Switch my copy" prompt). onVersionChange runs after a switch so
// the caller can reload the copy's cover, title and value.
// shareCover: the site shows this book with no cover, so while the copy has
// no picture the editor offers to add a photo of it (saved on this copy only,
// reported through onSave like the editor's own upload).
export default function GradeEditor({ collectionId, initialData = {}, canonicalCover = null, releaseYear = null, gcdIssueId = null, shareCover = false, onSave, onVersionChange }) {
  const [open, setOpen] = useState(() => hasRecentSwitch(collectionId));
  // Keeps the photo panel (and its confirmation) up after the photo is saved.
  const [coverShared, setCoverShared] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const [slabCompany, setSlabCompany] = useState(initialData.slab_company || "");
  const [gradeNumeric, setGradeNumeric] = useState(initialData.grade_numeric ?? "");
  const [condition, setCondition] = useState(initialData.condition || "");
  const [certNumber, setCertNumber] = useState(initialData.slab_cert_number || "");
  const [notes, setNotes] = useState(initialData.notes || "");
  const [purchasePrice, setPurchasePrice] = useState(
    initialData.purchase_price != null ? String(initialData.purchase_price) : ""
  );
  const [marketValue, setMarketValue] = useState(
    initialData.market_value != null ? String(initialData.market_value) : ""
  );
  const [userCoverUrl, setUserCoverUrl] = useState(initialData.user_cover_url || null);
  // Tracks the initialData prop itself (not derived state) so we can detect
  // a genuine prop change during render and re-sync userCoverUrl - e.g. when
  // library hydration delivers a freshly-uploaded photo for the same
  // component instance. Adjusting state during render (React's documented
  // pattern for this) instead of in a useEffect avoids the extra
  // render-then-effect-then-render pass that tripped the
  // set-state-in-effect lint rule.
  const [syncedCoverUrl, setSyncedCoverUrl] = useState(initialData.user_cover_url || null);
  if (syncedCoverUrl !== (initialData.user_cover_url || null)) {
    setSyncedCoverUrl(initialData.user_cover_url || null);
    setUserCoverUrl(initialData.user_cover_url || null);
  }
  const [uploading, setUploading] = useState(false);
  // Variant + multi-copy fields. variantLabel is freeform (collector types
  // "Newsstand", "Cover B", etc.). copyNumber distinguishes duplicates of
  // the same (issue, variant) - defaults to 1.
  const [variantLabel, setVariantLabel] = useState(initialData.variant_label || "");
  const [copyNumber, setCopyNumber] = useState(
    initialData.copy_number != null ? String(initialData.copy_number) : "1"
  );
  const [openToTrade, setOpenToTrade] = useState(Boolean(initialData.open_to_trade));
  const [tradeSaving, setTradeSaving] = useState(false);

  const isSlabbed = !!slabCompany;

  function handleVersionSwitched(item, meta) {
    if (!item) return;
    setVariantLabel(item.variant_label || "");
    setUserCoverUrl(item.user_cover_url || null);
    onSave?.({ variant_label: item.variant_label ?? null, user_cover_url: item.user_cover_url ?? null });
    onVersionChange?.(item, meta);
  }

  async function toggleTrade(next) {
    const previous = openToTrade;
    setOpenToTrade(next);
    setTradeSaving(true);
    setError(null);
    try {
      const response = await authedFetch("/api/collection/bulk", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: collectionId, open_to_trade: next }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      onSave?.({ open_to_trade: next });
    } catch (err) {
      setOpenToTrade(previous);
      setError(err.message || "Could not update trade setting.");
    } finally { setTradeSaving(false); }
  }

  async function handleCoverFile(file) {
    if (!file || !collectionId) return;
    if (!COVER_TYPES[file.type]) {
      setError("Please choose a JPEG, PNG, WebP, GIF, HEIC or AVIF image.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError("Image too large (max 8MB).");
      return;
    }

    setUploading(true);
    setError(null);
    try {
      const supabase = getSupabaseClient();
      const path = `library/${collectionId}.${COVER_TYPES[file.type]}`;

      const { error: upErr } = await supabase.storage
        .from("comic-covers")
        .upload(path, file, { upsert: true, contentType: file.type });
      if (upErr) throw upErr;

      const { data: pub } = supabase.storage.from("comic-covers").getPublicUrl(path);
      // Cache-bust so the new image shows immediately after re-upload.
      const url = pub?.publicUrl ? `${pub.publicUrl}?t=${Date.now()}` : null;
      if (!url) throw new Error("Could not resolve public URL");

      const { error: dbErr } = await supabase
        .from("user_collections")
        .update({ user_cover_url: url })
        .eq("id", collectionId);
      if (dbErr) throw dbErr;

      setUserCoverUrl(url);
      onSave?.({ user_cover_url: url });
    } catch (err) {
      console.error("cover upload failed:", err);
      setError("Upload failed - please try again.");
    } finally {
      setUploading(false);
    }
  }

  // A catalog picture the collector says is their copy. Asks for the row back
  // because an update that matches nothing is not an error in Supabase.
  async function handlePickCover(url) {
    const { data, error: dbErr } = await getSupabaseClient()
      .from("user_collections")
      .update({ user_cover_url: url })
      .eq("id", collectionId)
      .select("id");
    if (dbErr) throw dbErr;
    if (!data?.length) throw new Error("That copy was not updated.");
    setUserCoverUrl(url);
    onSave?.({ user_cover_url: url });
  }

  async function handleRemoveCover() {
    if (!collectionId) return;
    setUploading(true);
    setError(null);
    try {
      const supabase = getSupabaseClient();
      const { error: dbErr } = await supabase
        .from("user_collections")
        .update({ user_cover_url: null })
        .eq("id", collectionId);
      if (dbErr) throw dbErr;
      setUserCoverUrl(null);
      onSave?.({ user_cover_url: null });
    } catch (err) {
      console.error("cover remove failed:", err);
      setError("Could not remove photo.");
    } finally {
      setUploading(false);
    }
  }

  async function handleSave() {
    if (!collectionId) return;
    setSaving(true);
    setError(null);

    try {
      const supabase = getSupabaseClient();

      const parsedPrice = purchasePrice.trim() !== "" ? Number(purchasePrice) : null;
      const parsedMarket = marketValue.trim() !== "" ? Number(marketValue) : null;
      const parsedCopy = copyNumber.trim() !== "" ? Number(copyNumber) : 1;
      if (!Number.isInteger(parsedCopy) || parsedCopy < 1) {
        setError("Copy # must be a whole number, 1 or more.");
        setSaving(false);
        return;
      }
      const payload = {
        condition: isSlabbed ? null : condition || null,
        grade_numeric: isSlabbed && gradeNumeric !== "" ? Number(gradeNumeric) : null,
        slab_company: slabCompany || null,
        slab_cert_number: isSlabbed && certNumber ? certNumber.trim() : null,
        notes: notes.trim() || null,
        purchase_price: parsedPrice != null && !Number.isNaN(parsedPrice) ? parsedPrice : null,
        market_value: parsedMarket != null && !Number.isNaN(parsedMarket) ? parsedMarket : null,
        variant_label: variantLabel.trim() || null,
        copy_number: Number.isFinite(parsedCopy) && parsedCopy >= 1 ? Math.floor(parsedCopy) : 1,
      };

      const { error: supabaseError } = await supabase
        .from("user_collections")
        .update(payload)
        .eq("id", collectionId);

      if (supabaseError) throw supabaseError;

      if (payload.grade_numeric != null || payload.condition != null) {
        trackEvent("grade_set", { slabbed: isSlabbed });
      }

      onSave?.(payload);
      setOpen(false);
    } catch (err) {
      console.error("GradeEditor save failed:", err);
      setError("Failed to save. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  // The form always starts from the copy as saved. The fields used to be set
  // once, when the card first rendered; the library paints from a browser
  // copy and refreshes a moment later, so after a reload Edit opened blank
  // while the badge showed the saved grade, and Save wiped the grade and
  // notes (Adam, 2026-11-21). Loading on every open closes that gap.
  function openEditor() {
    loadSaved();
    setOpen(true);
  }

  function loadSaved() {
    setSlabCompany(initialData.slab_company || "");
    setGradeNumeric(initialData.grade_numeric ?? "");
    setCondition(initialData.condition || "");
    setCertNumber(initialData.slab_cert_number || "");
    setNotes(initialData.notes || "");
    setPurchasePrice(initialData.purchase_price != null ? String(initialData.purchase_price) : "");
    setMarketValue(initialData.market_value != null ? String(initialData.market_value) : "");
    setVariantLabel(initialData.variant_label || "");
    setCopyNumber(initialData.copy_number != null ? String(initialData.copy_number) : "1");
    setOpenToTrade(Boolean(initialData.open_to_trade));
    setError(null);
  }

  function handleCancel() {
    loadSaved();
    setOpen(false);
  }

  const currentGrade = initialData.grade_numeric;
  const currentCondition = initialData.condition;
  const currentCompany = initialData.slab_company;
  const hasGradeData = currentGrade || currentCondition || initialData.notes;

  return (
    <div className="grade-editor-wrap">
      {/* Trigger row */}
      <div className="grade-editor-trigger" onClick={() => (open ? handleCancel() : openEditor())}>
        <div className="grade-editor-badge-row">
          <GradeBadge
            grade={currentGrade}
            company={currentCompany}
            condition={currentCondition}
          />
          {shareCover && !userCoverUrl && !open && <span className="grade-editor-cover-ask">No cover yet. Add yours</span>}
          {initialData.notes && !currentGrade && !currentCondition && (
            <span className="grade-editor-note-preview">
              {initialData.notes.slice(0, 40)}{initialData.notes.length > 40 ? "…" : ""}
            </span>
          )}
        </div>
        <button
          type="button"
          className="grade-editor-btn"
          aria-label={open ? "Close editor" : "Edit this copy: grade, version, photo, notes"}
        >
          {open ? "Cancel" : hasGradeData ? "Edit" : "+ Grade / Edit"}
        </button>
      </div>

      {/* Inline editor panel */}
      {open && (
        <div className="grade-editor-panel">

          {((shareCover && !userCoverUrl) || coverShared) && gcdIssueId && collectionId && (
            <CoverPhotoPanel
              gcdIssueId={Number(gcdIssueId)}
              collectionId={collectionId}
              showPreview
              onDone={(_, url) => {
                setCoverShared(true);
                trackEvent("cover_photo_shared", { where: "library" });
                if (url) {
                  setUserCoverUrl(url);
                  onSave?.({ user_cover_url: url });
                }
              }}
            />
          )}

          {gcdIssueId && collectionId && (
            <CopyVersionPicker collectionId={collectionId} gcdIssueId={gcdIssueId} variantLabel={initialData.variant_label || null} userCoverUrl={userCoverUrl} onSwitched={handleVersionSwitched} onPickCover={handlePickCover} />
          )}

          {(initialData.status === "owned" || initialData.status === "for_sale") && (
            <label className="grade-trade-toggle">
              <span><strong>Open to trade</strong><small>Let collectors with matching wantlists know this copy could move.</small></span>
              <input type="checkbox" checked={openToTrade} disabled={tradeSaving} onChange={(event) => toggleTrade(event.target.checked)} />
            </label>
          )}

          {USER_COVER_UPLOAD_ENABLED && (
            <div className="grade-field grade-cover-field">
              <label className="grade-label">Your photo of this book</label>
              <div className="grade-cover-row">
                {userCoverUrl ? (
                  <img
                    src={userCoverUrl}
                    alt="Your photo"
                    className="grade-cover-thumb"
                  />
                ) : canonicalCover ? (
                  <img
                    src={canonicalCover}
                    alt="Issue cover"
                    className="grade-cover-thumb"
                    style={{ opacity: 0.5 }}
                  />
                ) : (
                  <div className="grade-cover-thumb grade-cover-thumb-empty" aria-hidden="true">
                    No photo
                  </div>
                )}
                <div className="grade-cover-actions">
                  <label className={`grade-cover-btn ${uploading ? "is-disabled" : ""}`}>
                    {uploading ? "Uploading…" : userCoverUrl ? "Replace" : "Upload"}
                    <input
                      type="file"
                      accept={Object.keys(COVER_TYPES).join(",")}
                      hidden
                      disabled={uploading}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleCoverFile(f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {userCoverUrl && (
                    <button
                      type="button"
                      className="grade-cover-remove"
                      onClick={handleRemoveCover}
                      disabled={uploading}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
              <div className="grade-cover-hint">
                Adds your specific copy to insurance PDFs and the public profile. Max 8MB.
              </div>
            </div>
          )}

          <>
              {/* Slab company */}
              <div className="grade-field">
                <label className="grade-label">Grading Company</label>
                <select
                  className="grade-select"
                  value={slabCompany}
                  onChange={(e) => {
                    setSlabCompany(e.target.value);
                    if (!e.target.value) {
                      setGradeNumeric("");
                      setCertNumber("");
                    }
                  }}
                >
                  {SLAB_COMPANIES.map((c) => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </select>
              </div>

              {/* Slabbed: numeric grade + cert */}
              {isSlabbed ? (
                <>
                  <div className="grade-field">
                    <label className="grade-label">Grade</label>
                    <select
                      className="grade-select"
                      value={gradeNumeric}
                      onChange={(e) => setGradeNumeric(e.target.value)}
                    >
                      <option value="">Select grade</option>
                      {CGC_GRADES.map((g) => (
                        <option key={g} value={g}>{g.toFixed(1)}</option>
                      ))}
                    </select>
                  </div>

                  <div className="grade-field">
                    <label className="grade-label">Cert Number</label>
                    <input
                      className="grade-input"
                      type="text"
                      placeholder="e.g. 4389276001"
                      value={certNumber}
                      onChange={(e) => setCertNumber(e.target.value)}
                    />
                    {certNumber.trim() && CERT_LOOKUP_URLS[slabCompany] && (
                      <div className="grade-hint">
                        <a
                          href={CERT_LOOKUP_URLS[slabCompany]}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="grade-hint-link"
                        >
                          Verify this cert on {slabCompany === "CGC SS" ? "CGC" : slabCompany}&rsquo;s registry →
                        </a>
                      </div>
                    )}
                  </div>

                  {/* Grade preview badge */}
                  {gradeNumeric && (
                    <div style={{ marginBottom: 10 }}>
                      <GradeBadge grade={Number(gradeNumeric)} company={slabCompany} />
                    </div>
                  )}
                </>
              ) : (
                /* Raw: condition dropdown */
                <div className="grade-field">
                  <label className="grade-label">Condition</label>
                  <select
                    className="grade-select"
                    value={condition}
                    onChange={(e) => setCondition(e.target.value)}
                  >
                    {RAW_CONDITIONS.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </div>
              )}
          </>

          {/* Variant + copy number - distinguishes "Cover B" from "Newsstand"
              and "Copy 1 of 2" from "Copy 2 of 2" when the collector owns
              multiple copies of the same physical issue. */}
          <div className="grade-field-row">
            <div className="grade-field" style={{ flex: 2 }}>
              <label className="grade-label">Variant / Edition</label>
              <input
                className="grade-input"
                type="text"
                placeholder="e.g. Newsstand, Cover B, 1:25 Incentive"
                value={variantLabel}
                onChange={(e) => setVariantLabel(e.target.value)}
                maxLength={60}
              />
            </div>
            <div className="grade-field" style={{ flex: 1 }}>
              <label className="grade-label">Copy #</label>
              <input
                className="grade-input"
                type="number"
                min="1"
                step="1"
                value={copyNumber}
                onChange={(e) => setCopyNumber(e.target.value)}
              />
            </div>
          </div>

          {/* Purchase price */}
          <div className="grade-field">
            <label className="grade-label">Paid ($)</label>
            <input
              className="grade-input"
              type="number"
              min="0"
              step="0.01"
              placeholder="e.g. 12.00"
              value={purchasePrice}
              onChange={(e) => setPurchasePrice(e.target.value)}
            />
            {(() => {
              const estimate = estimateCoverPrice(releaseYear);
              if (estimate == null || purchasePrice) return null;
              return (
                <div className="grade-hint">
                  Original cover price ~${estimate.toFixed(2)} ({releaseYear}).{" "}
                  <button
                    type="button"
                    className="grade-hint-link"
                    onClick={() => setPurchasePrice(estimate.toFixed(2))}
                  >
                    Use this
                  </button>
                </div>
              );
            })()}
          </div>

          {/* Market value (self-reported for now; automated in Phase 3) */}
          <div className="grade-field">
            <label className="grade-label">Market Value ($)</label>
            <input
              className="grade-input"
              type="number"
              min="0"
              step="0.01"
              placeholder="e.g. 85.00"
              value={marketValue}
              onChange={(e) => setMarketValue(e.target.value)}
            />
          </div>

          {/* Notes */}
          <div className="grade-field">
            <label className="grade-label">Notes</label>
            <textarea
              className="grade-textarea"
              placeholder="Spine stress, colour touch, tanning… anything worth noting."
              value={notes}
              rows={3}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {error && (
            <div className="grade-error">{error}</div>
          )}

          <div className="grade-actions">
            <button
              type="button"
              className="grade-save-btn"
              onClick={handleSave}
              disabled={saving}
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              className="grade-cancel-btn"
              onClick={handleCancel}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
