"use client";

/* eslint-disable @next/next/no-img-element */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { KeyRound } from "lucide-react";
import { coverThumb } from "@/lib/coverThumb";
import { isUnnumberedIssue, issueNumberSuffix, issueNumberText } from "@/lib/issueNumberLabel";
import {
  clampBlock,
  filterRunIssues,
  issueRunStatus,
  locateIssue,
  runBlocks,
  runFilterCounts,
} from "@/lib/seriesRunView";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "keys", label: "Keys" },
  { id: "own", label: "I own", member: true },
  { id: "missing", label: "Missing", member: true },
  { id: "want", label: "Wantlist", member: true },
];

function numberLabel(issue, series) {
  if (isUnnumberedIssue(issue.issue_number)) {
    return series.format_tag || (series.format_noun === "one-shot" ? "One-shot" : "Book");
  }
  return issueNumberText(issue.issue_number) || "Issue";
}

// The issue run on a series page: covers or a list, filter chips with
// counts, blocks of 100 and a "Go to #" box. State comes from the page,
// which keeps it in the address bar (src/lib/seriesRunView.js).
export default function SeriesRun({
  series,
  seriesId,
  issues,
  runView,
  onRunViewChange,
  user,
  collectionIds,
  wishlistIds,
  keyByIssueId,
  markingMode,
  selectedIssueIds,
  onToggleSelect,
  onLibraryChange,
}) {
  const [goTo, setGoTo] = useState("");
  const [goToMiss, setGoToMiss] = useState(false);
  const [target, setTarget] = useState(null);

  const keyIds = useMemo(() => new Set(keyByIssueId.keys()), [keyByIssueId]);
  const ctx = useMemo(() => ({ collectionIds, wishlistIds, keyIds }), [collectionIds, wishlistIds, keyIds]);
  const counts = useMemo(() => runFilterCounts(issues, ctx), [issues, ctx]);
  const filtered = useMemo(() => filterRunIssues(issues, runView.show, ctx), [issues, runView.show, ctx]);
  const blocks = useMemo(() => runBlocks(filtered), [filtered]);
  const block = clampBlock(runView.block, blocks.length);
  const current = blocks[block - 1];
  const shown = current ? filtered.slice(current.start, current.end) : [];
  const next = blocks[block] ?? null;

  // Scroll a "Go to" result into view once its block has rendered.
  useEffect(() => {
    if (!target) return;
    const el = document.getElementById(`run-issue-${target}`);
    if (el) el.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setTarget(null), 2400);
    return () => clearTimeout(timer);
  }, [target, block, runView.view]);

  function update(changes) {
    onRunViewChange({ ...runView, ...changes });
  }

  function jumpToBlock(n) {
    update({ block: n });
    document.getElementById("issues")?.scrollIntoView({ block: "start" });
  }

  function submitGoTo(event) {
    event.preventDefault();
    let found = locateIssue(filtered, goTo);
    let show = runView.show;
    const typed = goTo.trim().replace(/^#\s*/, "").toLowerCase();
    // A number the current filter hides: look in the whole run instead.
    if (runView.show !== "all" && (!found || String(found.issue.issue_number).toLowerCase() !== typed)) {
      const wide = locateIssue(issues, goTo);
      if (wide && String(wide.issue.issue_number).toLowerCase() === typed) {
        found = wide;
        show = "all";
      }
    }
    if (!found) {
      setGoToMiss(true);
      return;
    }
    setGoToMiss(false);
    update({ show, block: found.block });
    setTarget(String(found.issue.id));
  }

  const memberFilters = FILTERS.filter((f) => (f.member ? Boolean(user) : true) && (f.id !== "keys" || counts.keys > 0));

  return (
    <section className="series-run" aria-labelledby="issues">
      <div className="series-run-head">
        <h2 id="issues">Issues <span>{issues.length.toLocaleString("en-US")}</span></h2>
        <div className="series-run-tools">
          <div className="series-run-switch" role="group" aria-label="Show issues as">
            {["covers", "list"].map((view) => (
              <button
                key={view}
                type="button"
                aria-pressed={runView.view === view}
                className={runView.view === view ? "is-on" : ""}
                onClick={() => update({ view })}
              >
                {view === "covers" ? "Covers" : "List"}
              </button>
            ))}
          </div>
          <label className="series-run-sort">
            <span>Sort</span>
            <select value={runView.sort} onChange={(e) => update({ sort: e.target.value, block: 1 })}>
              <option value="issue-asc">Issue # ascending</option>
              <option value="issue-desc">Issue # descending</option>
              <option value="year-asc">Year ascending</option>
              <option value="year-desc">Year descending</option>
            </select>
          </label>
          {issues.length > 0 && (
            <Link className="series-run-checklist" href={`/series/${seriesId}/checklist`}>Printable checklist</Link>
          )}
        </div>
      </div>

      <div className="series-run-filters" role="group" aria-label="Which issues">
        {memberFilters.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={runView.show === f.id}
            className={runView.show === f.id ? "is-on" : ""}
            onClick={() => update({ show: f.id, block: 1 })}
          >
            {f.label} <span>{counts[f.id].toLocaleString("en-US")}</span>
          </button>
        ))}
      </div>

      {(blocks.length > 1 || issues.length > 24) && (
        <div className="series-run-jump">
          {blocks.length > 1 && (
            <nav className="series-run-blocks" aria-label="Jump to issues">
              {blocks.map((b) => (
                <button
                  key={b.index}
                  type="button"
                  aria-current={b.index === block ? "true" : undefined}
                  className={b.index === block ? "is-on" : ""}
                  onClick={() => jumpToBlock(b.index)}
                >
                  {b.label}
                </button>
              ))}
            </nav>
          )}
          <form className="series-run-goto" onSubmit={submitGoTo} role="search">
            <label htmlFor="series-run-goto">Go to #</label>
            <input
              id="series-run-goto"
              inputMode="numeric"
              autoComplete="off"
              value={goTo}
              onChange={(e) => { setGoTo(e.target.value); setGoToMiss(false); }}
              placeholder="#"
            />
            <button type="submit">Go</button>
            {goToMiss && <span className="series-run-goto-miss" role="status">No issue with that number here.</span>}
          </form>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="series-run-empty">
          {issues.length === 0
            ? "This series does not have canonical issue data available."
            : runView.show === "own"
              ? "You don't own any issues from this run yet."
              : runView.show === "want"
                ? "Nothing from this run is on your wantlist."
                : runView.show === "missing"
                  ? "You own every issue in this run."
                  : "No issues match."}
        </div>
      ) : runView.view === "list" ? (
        <div className={`series-run-list${markingMode ? " is-marking" : ""}`} role="table" aria-label={`${series.title} issues`}>
          <div className="series-run-row series-run-row--head" role="row">
            <span role="columnheader">{markingMode ? "Pick" : "Own"}</span>
            <span role="columnheader" className="series-run-col-cover"><span className="sr-only">Cover</span></span>
            <span role="columnheader">Issue</span>
            <span role="columnheader" className="series-run-col-note">Key</span>
            <span role="columnheader" className="series-run-col-year">Year</span>
            <span role="columnheader">{user ? "Status" : ""}</span>
          </div>
          {shown.map((issue) => (
            <ListRow
              key={issue.id}
              issue={issue}
              series={series}
              seriesId={seriesId}
              user={user}
              status={issueRunStatus(issue, ctx)}
              keyIssue={keyByIssueId.get(String(issue.id))}
              markingMode={markingMode}
              selected={selectedIssueIds.has(String(issue.id))}
              targeted={target === String(issue.id)}
              onToggleSelect={onToggleSelect}
              onLibraryChange={onLibraryChange}
            />
          ))}
        </div>
      ) : (
        <div className="series-run-grid">
          {shown.map((issue) => (
            <CoverTile
              key={issue.id}
              issue={issue}
              series={series}
              seriesId={seriesId}
              user={user}
              status={issueRunStatus(issue, ctx)}
              keyIssue={keyByIssueId.get(String(issue.id))}
              markingMode={markingMode}
              selected={selectedIssueIds.has(String(issue.id))}
              targeted={target === String(issue.id)}
              onToggleSelect={onToggleSelect}
              onLibraryChange={onLibraryChange}
            />
          ))}
        </div>
      )}

      {current && filtered.length > 0 && (
        <div className="series-run-foot">
          <span>
            Showing {current.label} · {shown.length.toLocaleString("en-US")} of {filtered.length.toLocaleString("en-US")}
          </span>
          {next && (
            <button type="button" onClick={() => jumpToBlock(next.index)}>
              Next: {next.label} <span aria-hidden="true">→</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function StatusActions({ issueKey, status, user, seriesId, onLibraryChange, compact = false }) {
  if (!user) {
    return (
      <Link href={`/signup?next=${encodeURIComponent(`/series/${seriesId}`)}`} className="run-act">
        + Save
      </Link>
    );
  }
  if (status) {
    return (
      <button type="button" className="run-act run-act--quiet" onClick={() => onLibraryChange(issueKey, null)}>
        Remove
      </button>
    );
  }
  return (
    <>
      <button type="button" className="run-act" onClick={() => onLibraryChange(issueKey, "owned")} aria-label={compact ? "Add to your collection" : undefined}>
        + Own
      </button>
      <button type="button" className="run-act" onClick={() => onLibraryChange(issueKey, "wishlist")} aria-label={compact ? "Add to your wantlist" : undefined}>
        + Want
      </button>
    </>
  );
}

function CoverTile({ issue, series, seriesId, user, status, keyIssue, markingMode, selected, targeted, onToggleSelect, onLibraryChange }) {
  const key = String(issue.id);
  const major = Number(keyIssue?.tier) === 1;
  const owned = status === "own";
  return (
    <article
      id={`run-issue-${key}`}
      className={`run-tile${keyIssue ? " is-key" : ""}${major ? " is-major" : ""}${markingMode ? " is-marking" : ""}${selected ? " is-selected" : ""}${owned && markingMode ? " is-owned" : ""}${targeted ? " is-target" : ""}`}
    >
      <Link
        prefetch={false}
        href={`/issue/${issue.id}`}
        className="run-tile-link"
        aria-label={markingMode ? `${selected ? "Deselect" : "Select"} issue ${issue.issue_number}` : undefined}
        onClick={(event) => {
          if (!markingMode) return;
          event.preventDefault();
          onToggleSelect(key);
        }}
      >
        <span className="run-tile-cover">
          <img
            src={coverThumb(issue.cover || "/fallback-cover.png")}
            alt={`${series.title}${issueNumberSuffix(issue.issue_number)}${issue.release_year ? ` (${issue.release_year})` : ""} cover`}
            loading="lazy"
          />
          {owned && <span className="run-owned-check" aria-label="You own this">✓</span>}
          {status === "want" && <span className="run-want-tag">WANT</span>}
          {keyIssue && (
            <span className="run-key-tag" title={`${major ? "Major key" : "Key"}: ${keyIssue.reason}`}>
              <KeyRound size={11} strokeWidth={2.6} aria-hidden="true" />
              {major ? "KEY" : null}
            </span>
          )}
          {selected && <span className="run-selected-check" aria-hidden="true">✓</span>}
        </span>
        <span className="run-tile-title">
          <strong>{numberLabel(issue, series)}</strong>
          {issue.release_year ? <small>{issue.release_year}</small> : null}
        </span>
        {keyIssue?.reason ? (
          <span className="run-tile-note" title={keyIssue.reason}>{keyIssue.reason}</span>
        ) : issue.title && issue.title !== series.title ? (
          <span className="run-tile-sub" title={issue.title}>{issue.title}</span>
        ) : null}
      </Link>
      {!markingMode && (
        <div className="run-tile-actions">
          <StatusActions issueKey={key} status={status} user={user} seriesId={seriesId} onLibraryChange={onLibraryChange} compact />
        </div>
      )}
    </article>
  );
}

function ListRow({ issue, series, seriesId, user, status, keyIssue, markingMode, selected, targeted, onToggleSelect, onLibraryChange }) {
  const key = String(issue.id);
  const owned = status === "own";
  return (
    <div
      id={`run-issue-${key}`}
      role="row"
      className={`series-run-row${keyIssue ? " is-key" : ""}${selected ? " is-selected" : ""}${targeted ? " is-target" : ""}${owned && markingMode ? " is-owned" : ""}`}
    >
      <span role="cell" className="series-run-own">
        {markingMode ? (
          <input
            type="checkbox"
            checked={selected}
            disabled={owned}
            onChange={() => onToggleSelect(key)}
            aria-label={`Select issue ${issue.issue_number}`}
          />
        ) : owned ? (
          <span className="run-owned-check run-owned-check--inline" aria-label="You own this">✓</span>
        ) : null}
      </span>
      <span role="cell" className="series-run-col-cover">
        <img src={coverThumb(issue.cover || "/fallback-cover.png")} alt="" loading="lazy" width={32} height={48} />
      </span>
      <span role="cell" className="series-run-issue">
        <Link prefetch={false} href={`/issue/${issue.id}`}>
          {numberLabel(issue, series)}
          {issue.title && issue.title !== series.title ? <small> {issue.title}</small> : null}
        </Link>
        {keyIssue?.reason && <span className="series-run-note-inline">{keyIssue.reason}</span>}
      </span>
      <span role="cell" className="series-run-col-note">
        {keyIssue?.reason ? (
          <span className={Number(keyIssue.tier) === 1 ? "is-major" : ""}>
            <KeyRound size={12} strokeWidth={2.6} aria-hidden="true" /> {keyIssue.reason}
          </span>
        ) : null}
      </span>
      <span role="cell" className="series-run-col-year">{issue.release_year || ""}</span>
      <span role="cell" className="series-run-status">
        {!markingMode && (
          <>
            {status === "own" && <em className="is-own">In collection</em>}
            {status === "want" && <em className="is-want">Wantlist</em>}
            <StatusActions issueKey={key} status={status} user={user} seriesId={seriesId} onLibraryChange={onLibraryChange} />
          </>
        )}
      </span>
    </div>
  );
}
