"use client";

import { useState } from "react";
import Link from "next/link";
import { authedFetch } from "@/lib/apiClient";
import { boxTitle } from "@/lib/boxes";
import { booksLabel, bulkActions } from "@/lib/librarySelection";

// The bar that rides along the bottom of the library while books are
// picked. Each action is an async function from the page that returns the
// line to show, or throws with the reason.
export default function LibrarySelectBar({
  picked,
  pageCount,
  allPicked,
  onPickPage,
  onClear,
  onDone,
  boxes,
  onMove,
  onSale,
  onAddToList,
  onRemove,
  marketplaceAllowed = true,
}) {
  const actions = bulkActions(picked);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [panel, setPanel] = useState("");
  const [boxTarget, setBoxTarget] = useState("");
  const [lists, setLists] = useState(null);
  const [listTarget, setListTarget] = useState("");

  async function run(name, fn) {
    setBusy(name); setError(""); setMessage("");
    try {
      const line = await fn();
      setMessage(line || "");
      setPanel("");
    } catch (err) {
      setError(err?.message || "That didn't work. Try again.");
    } finally {
      setBusy("");
    }
  }

  async function openLists() {
    setPanel(panel === "list" ? "" : "list");
    if (lists) return;
    try {
      const response = await authedFetch("/api/lists", { cache: "no-store" });
      const body = await response.json().catch(() => []);
      if (!response.ok) throw new Error(body.error || "Could not load your lists.");
      setLists(Array.isArray(body) ? body : []);
      if (Array.isArray(body) && body[0]) setListTarget(body[0].id);
    } catch (err) {
      setLists([]);
      setError(err.message);
    }
  }

  const count = actions.count;
  return (
    <div className="library-select-bar" role="region" aria-label="Picked books">
      <div className="library-select-inner">
        <div className="library-select-head">
          <strong>{count ? `${booksLabel(count)} picked` : "Tap books to pick them"}</strong>
          {pageCount > 0 && !allPicked && (
            <button type="button" className="library-select-link" onClick={onPickPage}>Pick all {pageCount} here</button>
          )}
          {count > 0 && <button type="button" className="library-select-link" onClick={onClear}>Clear</button>}
          <button type="button" className="library-select-done" onClick={onDone}>Done</button>
        </div>

        {count > 0 && (
          <div className="library-select-actions">
            {actions.box && (
              <button type="button" className={panel === "box" ? "is-on" : ""} aria-expanded={panel === "box"} onClick={() => setPanel(panel === "box" ? "" : "box")} disabled={Boolean(busy)}>
                Move to box
              </button>
            )}
            {actions.sell > 0 && marketplaceAllowed && (
              <button type="button" onClick={() => run("sell", () => onSale(true))} disabled={Boolean(busy)}>
                {busy === "sell" ? "Listing..." : `Put ${actions.sell === count ? "" : `${actions.sell} `}up for sale`}
              </button>
            )}
            {actions.sell > 0 && !marketplaceAllowed && <span className="library-select-note">Selling is open to approved members while the marketplace grows.</span>}
            {actions.unsell > 0 && (
              <button type="button" onClick={() => run("unsell", () => onSale(false))} disabled={Boolean(busy)}>
                {busy === "unsell" ? "Updating..." : `Take ${actions.unsell === count ? "" : `${actions.unsell} `}off sale`}
              </button>
            )}
            {actions.list > 0 && (
              <button type="button" className={panel === "list" ? "is-on" : ""} aria-expanded={panel === "list"} onClick={openLists} disabled={Boolean(busy)}>
                Add to list
              </button>
            )}
            <button
              type="button"
              className="is-danger"
              onClick={() => {
                const ok = window.confirm(`Remove ${booksLabel(count)} from your library?\n\nAny photo you added of these copies goes with them. Books listed for sale come off the marketplace.`);
                if (ok) run("remove", onRemove);
              }}
              disabled={Boolean(busy)}
            >
              {busy === "remove" ? "Removing..." : "Remove"}
            </button>
          </div>
        )}

        {panel === "box" && count > 0 && (
          <div className="library-select-panel">
            {boxes?.length ? (
              <>
                <label>
                  <span>Move to</span>
                  <select value={boxTarget} onChange={(event) => setBoxTarget(event.target.value)}>
                    <option value="">Pick a box</option>
                    <option value="none">No box</option>
                    {boxes.map((box) => <option key={box.id} value={box.id}>{boxTitle(box)}</option>)}
                  </select>
                </label>
                <button type="button" className="library-select-go" disabled={!boxTarget || Boolean(busy)} onClick={() => run("box", () => onMove(boxTarget === "none" ? null : boxTarget))}>
                  {busy === "box" ? "Moving..." : "Move"}
                </button>
              </>
            ) : (
              <Link className="library-select-go" href="/library/boxes?new=1">Make a box first</Link>
            )}
          </div>
        )}

        {panel === "list" && count > 0 && (
          <div className="library-select-panel">
            {lists == null ? (
              <span className="library-select-note">Loading your lists...</span>
            ) : lists.length ? (
              <>
                <label>
                  <span>Add to</span>
                  <select value={listTarget} onChange={(event) => setListTarget(event.target.value)}>
                    {lists.map((list) => <option key={list.id} value={list.id}>{list.title}</option>)}
                  </select>
                </label>
                <button
                  type="button"
                  className="library-select-go"
                  disabled={!listTarget || Boolean(busy)}
                  onClick={() => {
                    const list = lists.find((row) => row.id === listTarget);
                    run("list", () => onAddToList(list));
                  }}
                >
                  {busy === "list" ? "Adding..." : "Add"}
                </button>
              </>
            ) : (
              <Link className="library-select-go" href="/lists/new">Make a list first</Link>
            )}
          </div>
        )}

        {(message || error) && (
          <p className={error ? "library-select-error" : "library-select-message"} role="status">{error || message}</p>
        )}
      </div>
    </div>
  );
}
