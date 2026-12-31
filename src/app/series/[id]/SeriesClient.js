"use client";

/* eslint-disable @next/next/no-img-element */

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLibrary } from "@/context/LibraryContext";
import { trackEvent } from "@/lib/analytics";
import { authedFetch } from "@/lib/apiClient";
import AdSlot from "@/components/AdSlot";
import { SLOT } from "@/lib/houseAds";
import { coverThumb } from "@/lib/coverThumb";
import { buildSeriesIntro } from "@/lib/seriesSeo";
import SeriesKeyStrip from "@/components/series/SeriesKeyStrip";
import SeriesRun from "@/components/series/SeriesRun";
import { publisherHref } from "@/lib/publisherPages";
import { ageSpanLabel, heroKeyCovers } from "@/lib/seriesPage";
import { DEFAULT_RUN_VIEW, runViewSearch } from "@/lib/seriesRunView";
import {
  buildRunQuickAddPayload,
  RUN_QUICK_ADD_LIMIT,
  selectableIssueIds,
  selectIssueRange,
} from "@/lib/runQuickAdd";

// The publisher as a link to its page when it has one.
function publisherLink(name) {
  const href = publisherHref(name);
  return href ? <Link href={href}>{name}</Link> : <span>{name}</span>;
}

function CreatorLinks({ creators }) {
  return (creators ?? []).map((creator, index, list) => (
    <span key={creator.slug}>
      {index ? (index === list.length - 1 ? " and " : ", ") : ""}
      <Link href={`/creator/${creator.slug}`}>{creator.name}</Link>
    </span>
  ));
}

function issueSortValue(issueNumber) {
  // Comics often store dual-numbered issues like "30 (471)" (Vol 2 / Vol 1
  // legacy numbering - Spider-Man, Fantastic Four, X-Men all do this), or
  // "1A", "1.MU", "300.1". A naive Number() returns NaN on these and shoves
  // them to the end. Extract the leading numeric portion so they sort by
  // their primary issue number.
  const raw = String(issueNumber ?? "").trim();
  if (!raw) return Number.MAX_SAFE_INTEGER;

  const num = Number(raw);
  if (!Number.isNaN(num)) return num;

  const match = raw.match(/^(-?\d+(\.\d+)?)/);
  if (match) {
    const parsed = Number(match[1]);
    if (!Number.isNaN(parsed)) return parsed;
  }

  return Number.MAX_SAFE_INTEGER;
}

// initialSeries is the /api/series/[id] payload rendered on the server
// (src/app/series/[id]/page.js), so the issue grid is in the first HTML.
// null means the server did not have it and the client fetches as before.
const TRADE_NOUNS = { TPB: "trade paperback", HC: "hardcover", Omnibus: "omnibus" };

export default function SeriesClient({ initialSeries = null, initialOwnMode = false, initialRunView = DEFAULT_RUN_VIEW }) {
  const { id } = useParams();
  const [series, setSeries] = useState(initialSeries);
  const [loading, setLoading] = useState(!initialSeries);
  const skipFetchFor = useRef(initialSeries ? id : null);
  // Covers or list, the filter, the sort and the block of 100 on screen.
  // The server reads them from the URL (page.js) so the first HTML matches;
  // changes go back into the URL so Back from an issue lands on the same block.
  const [runView, setRunView] = useState(initialRunView);

  function changeRunView(next) {
    setRunView(next);
    if (typeof window === "undefined") return;
    const search = runViewSearch(window.location.search, next);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${window.location.hash}`);
  }

  const { user, loading: authLoading } = useAuth();
  const {
    collectionIds,
    wishlistIds,
    addToCollection,
    addRunToCollection,
    removeFromCollection,
  } = useLibrary();
  const [bulkAdding, setBulkAdding] = useState(false);
  const [bulkResult, setBulkResult] = useState(null);
  const [mutationError, setMutationError] = useState(null);
  const [ownMode, setOwnMode] = useState(initialOwnMode);
  const [selectedIssueIds, setSelectedIssueIds] = useState(new Set());
  const [rangeStartId, setRangeStartId] = useState(null);
  const [selectingRange, setSelectingRange] = useState(false);
  const [runAdding, setRunAdding] = useState(false);
  const [onPullList, setOnPullList] = useState(false);
  const [pullListLoading, setPullListLoading] = useState(false);
  const [pullListError, setPullListError] = useState(null);
  const markingMode = Boolean(user && ownMode);

  useEffect(() => {
    if (authLoading || !user || !series?.gcd_id) return;
    let active = true;
    authedFetch(`/api/pull-list?series_gcd_id=${Number(series.gcd_id)}`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not check your pull list.");
        if (active) setOnPullList(Boolean(body.following));
      })
      .catch((error) => {
        console.error("Pull list status failed:", error);
        if (active) setPullListError(error.message);
      })
      .finally(() => {
        if (active) setPullListLoading(false);
      });
    return () => { active = false; };
  }, [authLoading, series?.gcd_id, user]);

  async function togglePullList() {
    if (!series?.gcd_id || pullListLoading) return;
    const previous = onPullList;
    setOnPullList(!previous);
    setPullListLoading(true);
    setPullListError(null);
    try {
      const response = await authedFetch("/api/pull-list", {
        method: previous ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ series_gcd_id: Number(series.gcd_id) }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not update your pull list.");
      setOnPullList(Boolean(body.following));
    } catch (error) {
      setOnPullList(previous);
      setPullListError(error.message);
    } finally {
      setPullListLoading(false);
    }
  }

  async function updateIssueLibrary(issueId, status) {
    try {
      const result = status
        ? await addToCollection(issueId, status)
        : await removeFromCollection(issueId, {
            scope: collectionIds?.has(String(issueId)) ? "latest-copy" : "wishlist",
          });
      setMutationError(
        result?.ok === false ? result.error || "Library update failed" : null
      );
    } catch (err) {
      console.error("Series issue library update failed:", err);
      setMutationError("Library update failed");
    }
  }

  useEffect(() => {
    if (!id) return;
    if (skipFetchFor.current !== null && skipFetchFor.current === id) {
      skipFetchFor.current = null;
      return;
    }
    skipFetchFor.current = null;

    async function loadSeries() {
      setLoading(true);

      try {
        const res = await fetch(`/api/series/${id}`, { cache: "no-store" });
        const data = await res.json();

        if (!res.ok || !data?.series) {
          setSeries(null);
          return;
        }

        setSeries(data.series);
      } catch (err) {
        console.error("Series page load failed:", err);
        setSeries(null);
      } finally {
        setLoading(false);
      }
    }

    loadSeries();
  }, [id]);

  // Funnel: one view event per loaded series, after auth has settled so
  // logged_in is real rather than "not resolved yet".
  useEffect(() => {
    if (!series?.id || authLoading) return;
    trackEvent("series_view", {
      series_id: series.id,
      series_title: series.title,
      publisher: series.publisher,
      logged_in: Boolean(user),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series?.id, authLoading]);

  const sortMode = runView.sort;
  const sortedIssues = useMemo(() => {
    if (!series?.issues) return [];

    const issues = [...series.issues];

    if (sortMode === "issue-desc") {
        issues.sort(
        (a, b) => issueSortValue(b.issue_number) - issueSortValue(a.issue_number)
        );
    } else if (sortMode === "year-asc") {
        issues.sort((a, b) => (a.release_year ?? 0) - (b.release_year ?? 0));
    } else if (sortMode === "year-desc") {
        issues.sort((a, b) => (b.release_year ?? 0) - (a.release_year ?? 0));
    } else {
        issues.sort(
        (a, b) => issueSortValue(a.issue_number) - issueSortValue(b.issue_number)
        );
    }

    const deduped = [];
    const seen = new Set();

    for (const issue of issues) {
        const key = String(issue?.issue_number ?? "").trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        deduped.push(issue);
    }

    return deduped;
    }, [series, sortMode]);

  // A new member picking a series from the empty library, or coming back from
  // signup, lands here with ?own=1. On a phone the marking tools sit a screen
  // and a half down with nothing pointing at them, so go there. Once, after
  // auth has settled.
  const ownLandingDone = useRef(false);
  useEffect(() => {
    if (!initialOwnMode || authLoading || !user || !sortedIssues.length || ownLandingDone.current) return;
    ownLandingDone.current = true;
    document.getElementById("mark-owned")?.scrollIntoView({ block: "start" });
  }, [initialOwnMode, authLoading, user, sortedIssues.length]);

  function toggleIssueSelection(issueId) {
    const key = String(issueId);
    if (collectionIds?.has(key)) return;

    if (selectingRange) {
      if (!rangeStartId) {
        setRangeStartId(key);
        setSelectedIssueIds(new Set([key]));
        return;
      }
      const range = selectIssueRange(sortedIssues, rangeStartId, key, collectionIds)
        .slice(0, RUN_QUICK_ADD_LIMIT);
      setSelectedIssueIds(new Set(range));
      setRangeStartId(null);
      setSelectingRange(false);
      return;
    }

    setSelectedIssueIds((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else if (next.size < RUN_QUICK_ADD_LIMIT) next.add(key);
      return next;
    });
  }

  async function handleRunAdd() {
    const payload = buildRunQuickAddPayload(selectedIssueIds, collectionIds);
    if (!payload.issue_ids.length) return;

    setRunAdding(true);
    setMutationError(null);
    const ids = payload.issue_ids.map((issueId) => `gcd-${issueId}`);
    const result = await addRunToCollection(ids);
    setRunAdding(false);
    if (!result.ok) {
      setMutationError(result.error || "Could not add those issues.");
      return;
    }

    setSelectedIssueIds(new Set());
    trackEvent("run_quick_add", {
      count: result.added?.length ?? ids.length,
      series_id: series.id,
    });
  }

  // Run completion math. issue.id is already the library key
  // ("gcd-<gcd_id>" for GCD issues, plain uuid for local user comics) - same
  // shape LibraryContext stores in collectionIds / wishlistIds.
  const runStats = useMemo(() => {
    if (!sortedIssues.length) return { owned: 0, wishlisted: 0, total: 0, missing: [] };
    let owned = 0;
    let wishlisted = 0;
    const missing = [];
    for (const issue of sortedIssues) {
      const key = String(issue?.id ?? "");
      if (!key) continue;
      if (collectionIds?.has(key)) owned += 1;
      else if (wishlistIds?.has(key)) wishlisted += 1;
      else missing.push(issue);
    }
    return { owned, wishlisted, total: sortedIssues.length, missing };
  }, [sortedIssues, collectionIds, wishlistIds]);

  const runPct = runStats.total > 0 ? Math.round((runStats.owned / runStats.total) * 100) : 0;

  async function handleAddAllMissingToWantlist() {
    if (!user?.id || runStats.missing.length === 0) return;
    // Long runs (1000+ Action Comics, 700+ Spider-Man) can blow up the
    // optimistic-state churn. Confirm first for >50.
    if (runStats.missing.length > 50) {
      const ok = window.confirm(
        `You're about to add ${runStats.missing.length} issues to your wantlist. This may take a moment. Continue?`
      );
      if (!ok) return;
    }
    setBulkAdding(true);
    setBulkResult(null);
    let added = 0;
    let failed = 0;
    for (const issue of runStats.missing) {
      try {
        const result = await addToCollection(String(issue.id), "wishlist");
        if (result?.ok === false) failed += 1;
        else added += 1;
      } catch (err) {
        console.error("Run-completion bulk add failed for", issue.id, err);
        failed += 1;
      }
    }
    setBulkAdding(false);
    setBulkResult({ added, failed });
  }

  if (loading) {
    return (
      <main className="page-wrapper">
        <p>Loading…</p>
      </main>
    );
  }

  if (!series) {
    return (
      <main className="page-wrapper">
        <p>Series not found.</p>
      </main>
    );
  }

  const yearLabel =
    series.year_start && series.year_end
      ? series.year_start === series.year_end
        ? `${series.year_start}`
        : `${series.year_start}–${series.year_end}`
      : "Year unknown";
  const ageLabel = ageSpanLabel(series.year_start, series.year_end);
  const backCovers = heroKeyCovers(series.key_issues, series.featured_cover);
  const majorKeyCount = (series.key_issues ?? []).filter((issue) => Number(issue.tier) === 1).length;
  // Key issues by grid id ("gcd-<id>"), so the run grid can flag them.
  const keyByIssueId = new Map((series.key_issues ?? []).map((k) => [`gcd-${k.gcd_issue_id}`, k]));
  const yearCount = series.year_start && series.year_end
    ? Math.max(1, Number(series.year_end) - Number(series.year_start) + 1)
    : null;
  const formatText = series.format_tag || series.format_label || (series.format_noun === "one-shot" ? "One-shot" : "Ongoing series");

  return (
    <main className="page-wrapper">
      <section className="comic-panel series-public-page">
        <nav className="series-breadcrumb" aria-label="Breadcrumb">
          {publisherLink(series.publisher)}<span aria-hidden="true">/</span><span>{series.title}</span><span aria-hidden="true">/</span><span>{series.year_start || "Unknown year"} series</span>
        </nav>

        <div className="series-public-hero">
          <div className={`series-cover-stack cover-count-${backCovers.length + 1}`}>
            {backCovers.map((cover, index) => (
              <img key={cover} src={coverThumb(cover)} alt="" className={`series-cover-back series-cover-back-${index + 1}`} width={220} height={330} loading="lazy" />
            ))}
            <img src={coverThumb(series.featured_cover || "/fallback-cover.png")} alt={series.title} className="series-cover-front" width={220} height={330} fetchPriority="high" loading="eager" />
          </div>
          <div className="series-hero-copy">
            <div className="series-eyebrow">{publisherLink(series.publisher)} <span>·</span> {formatText} <span>·</span> {yearLabel}</div>
            <h1 className="series-public-title">{series.title} {series.year_start && <small>({series.year_start})</small>}</h1>
            <div className="series-chip-row">
              {ageLabel && <span className="series-chip">{ageLabel}</span>}
              {(series.links ?? []).map((line) => <span className="series-chip" key={`${line.label}:${line.href}`}>{line.label} <Link href={line.href}>{line.title}{line.year ? ` (${line.year})` : ""}</Link></span>)}
              {Number(series.reprint_count) > 0 && <span className="series-chip">{Number(series.reprint_count).toLocaleString("en-US")} reprints worldwide</span>}
            </div>
            <div className="series-hero-blurb">
              <p>{buildSeriesIntro({ ...series, top_creators: null, creator_credited_issues: null })}</p>
              {(series.top_creators?.writers?.length > 0 || series.top_creators?.artists?.length > 0) && <p>
                {series.top_creators?.writers?.length > 0 && <>Written most by <CreatorLinks creators={series.top_creators.writers.slice(0, 2)} /></>}
                {series.top_creators?.writers?.length > 0 && series.top_creators?.artists?.length > 0 ? ", " : ""}
                {series.top_creators?.artists?.length > 0 && <>drawn most by <CreatorLinks creators={series.top_creators.artists.slice(0, 2)} /></>}.
              </p>}
            </div>
            <div className="series-stats-strip">
              <div><strong>{series.issue_count}</strong><span>issues</span></div>
              {series.key_issues?.length > 0 && <div><strong>{series.key_issues.length}</strong><span>key issues, {majorKeyCount} major</span></div>}
              <div><strong>{yearCount ?? "?"}</strong><span>{yearCount === 1 ? "year" : "years"}, {series.year_start && series.year_end ? `${series.year_start} to ${series.year_end}` : yearLabel}</span></div>
              {Number(series.member_stats?.owners) >= 3 ? <div><strong>{series.member_stats.owners}</strong><span>members own {series.member_stats.copies} copies</span></div> : Number(series.reprint_count) > 0 ? <div><strong>{Number(series.reprint_count).toLocaleString("en-US")}</strong><span>reprints worldwide</span></div> : null}
            </div>
            <div className="series-hero-actions">
              {/* Used to jump past the marking tools to the grid, with marking
                  still off. Now it turns marking on and lands on the tools. */}
              <Link
                href={sortedIssues.length > 0 ? "#mark-owned" : "#issues"}
                className="series-primary-action"
                onClick={() => {
                  if (user) setOwnMode(true);
                }}
              >
                Add issues I own
              </Link>
              {!authLoading && series.gcd_id && (user ? (
                <button
                  type="button"
                  className={`series-pull-list-action${onPullList ? " is-on" : ""}`}
                  onClick={togglePullList}
                  disabled={pullListLoading}
                >
                  {onPullList ? "✓ On your pull list" : "+ Add to pull list"}
                </button>
              ) : (
                <Link
                  href={`/signup?next=${encodeURIComponent(`/series/${id}`)}`}
                  className="series-pull-list-action"
                >
                  + Add to pull list
                </Link>
              ))}
            </div>
            {pullListError && <p className="series-pull-list-error" role="alert">{pullListError}</p>}
            {series.collected_from && (
              <div className="series-collected-from" role="note">
                <p>
                  <strong>This is the {TRADE_NOUNS[series.format_tag] ?? "collected edition"}.</strong>{" "}
                  Looking for the single issues? They&rsquo;re in{" "}
                  {series.collected_from.title}
                  {series.collected_from.year_start ? ` (${series.collected_from.year_start})` : ""}.
                </p>
                <Link
                  href={`/series/${series.collected_from.id}`}
                  className="series-collected-from-link"
                  onClick={() => trackEvent("trade_to_run", { from: series.gcd_id })}
                >
                  See {series.collected_from.issue_count > 1 ? `all ${series.collected_from.issue_count} issues` : "the issues"}{" "}&rarr;
                </Link>
              </div>
            )}
          </div>
        </div>

        <div className="series-legacy-hero" aria-hidden="true">

        <div
          style={{
            display: "grid",
            // Same auto-fit pattern as the issue page hero - collapses to
            // a single column under ~520px so phones don't horizontal-scroll.
            gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))",
            gap: "24px",
            alignItems: "start",
            marginBottom: "28px",
          }}
        >
          <div className="issue-cover-frame" style={{ maxWidth: 220, aspectRatio: "2 / 3" }}>
            {/* The page's largest paint: load it first, at a known size so
                nothing shifts when it arrives. */}
            <img
              src={coverThumb(series.featured_cover || "/fallback-cover.png")}
              alt={series.title}
              className="issue-cover-img"
              width={220}
              height={330}
              fetchPriority="high"
              loading="eager"
              style={{ height: "100%", objectFit: "cover" }}
            />
          </div>

          <div>
            <h1 className="hero-title" style={{ marginBottom: "10px" }}>
              {series.title}
            </h1>

            <p style={{ maxWidth: "760px", marginBottom: "12px" }}>
              {buildSeriesIntro(series)}
            </p>

            {series.links?.length > 0 && (
              <div style={{ maxWidth: "760px", marginBottom: "12px" }}>
                {series.links.map((line) => (
                  <div key={`${line.label}:${line.href}`} style={{ marginBottom: line.note ? "6px" : "2px" }}>
                    <div>
                      {line.label}{" "}
                      <strong><Link href={line.href}>{line.title}</Link></strong>
                      {line.year ? ` (${line.year})` : ""}
                    </div>
                    {line.note && (
                      <div className="muted" style={{ fontSize: "0.875rem" }}>{line.note}</div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {(series.top_creators?.writers?.length > 0 || series.top_creators?.artists?.length > 0) && (
              <p style={{ maxWidth: "760px", marginBottom: "12px" }}>
                {series.top_creators.writers?.length > 0 && (
                  <>Written by {series.top_creators.writers.map((creator, index, list) => (
                    <span key={creator.slug}>{index ? (index === list.length - 1 ? " and " : ", ") : ""}<Link href={`/creator/${creator.slug}`}>{creator.name}</Link></span>
                  ))}.</>
                )}{series.top_creators.artists?.length > 0 && (
                  <>{series.top_creators.writers?.length > 0 ? " " : ""}Art by {series.top_creators.artists.map((creator, index, list) => (
                    <span key={creator.slug}>{index ? (index === list.length - 1 ? " and " : ", ") : ""}<Link href={`/creator/${creator.slug}`}>{creator.name}</Link></span>
                  ))}.</>
                )}
              </p>
            )}

            <p className="muted" style={{ marginBottom: "16px" }}>
              {series.publisher} · {series.issue_count} issue
              {series.issue_count === 1 ? "" : "s"} · {yearLabel}
            </p>

            <div
              style={{
                display: "flex",
                gap: "10px",
                flexWrap: "wrap",
                marginBottom: "16px",
              }}
            >
              {series.format_tag ? (
                <span className="pill pill-format" title={series.format_label || series.format_tag_title || undefined}>{series.format_tag}</span>
              ) : (
                null
              )}
            </div>

            {series.collects?.length > 0 ? (
              // Collected edition: say what each volume collects (from GCD's
              // series notes) instead of the generic run blurb. Covers for
              // these come from their own ComicVine volume or not at all;
              // they never borrow the monthly's art.
              <div className="series-collects muted" style={{ maxWidth: "760px" }}>
                <p style={{ marginBottom: "6px" }}>
                  This is a collected edition. Each volume collects issues of the
                  ongoing series:
                </p>
                <ul className="series-collects-list">
                  {series.collects.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="muted" style={{ maxWidth: "760px" }}>
                Browse the run and jump into any issue.
              </p>
            )}
          </div>
        </div>

        </div>

        {/* One scrolling row of keys in place of the old full-width
            timeline, which filled about three screens before the first
            issue. The timeline lives on the Keys page. */}
        <SeriesKeyStrip seriesId={id} keys={series.key_issues} collectionIds={collectionIds} />

        {/* Run completion, only for a viewer with a book from this run. */}
        {user && sortedIssues.length > 0 && (runStats.owned > 0 || runStats.wishlisted > 0) && (
          <div className="series-run-progress">
            <div className="series-run-progress-line">
              <strong>You own {runStats.owned.toLocaleString("en-US")} of {runStats.total.toLocaleString("en-US")}</strong>
              {runStats.wishlisted > 0 && <span>{runStats.wishlisted.toLocaleString("en-US")} on your wantlist</span>}
              <b className={runPct === 100 ? "is-done" : ""}>{runPct}%</b>
            </div>
            <div className="series-run-progress-bar" aria-hidden="true">
              <span style={{ width: `${runPct}%` }} />
            </div>
            {runStats.missing.length > 0 && (
              <div className="series-run-progress-actions">
                <button type="button" onClick={handleAddAllMissingToWantlist} disabled={bulkAdding}>
                  {bulkAdding
                    ? `Adding ${runStats.missing.length.toLocaleString("en-US")}...`
                    : `+ Add all ${runStats.missing.length.toLocaleString("en-US")} missing to wantlist`}
                </button>
                {bulkResult && (
                  <span>
                    Added {bulkResult.added} to your wantlist{bulkResult.failed > 0 ? `, ${bulkResult.failed} failed` : ""}.
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {sortedIssues.length > 0 && (
          <div id="mark-owned" className="run-quick-add-toolbar">
            {user ? (
              <>
                <button
                  type="button"
                  className={`run-quick-add-toggle${ownMode ? " is-active" : ""}`}
                  onClick={() => {
                    setOwnMode((current) => !current);
                    setSelectingRange(false);
                    setRangeStartId(null);
                  }}
                >
                  {ownMode ? "Done marking" : "Mark what you own"}
                </button>
                {ownMode && (
                  <div className="run-quick-add-tools">
                    <button
                      type="button"
                      className={selectingRange ? "is-active" : ""}
                      onClick={() => {
                        setSelectingRange((current) => !current);
                        setRangeStartId(null);
                      }}
                    >
                      {selectingRange
                        ? rangeStartId
                          ? "Tap the last issue"
                          : "Tap the first issue"
                        : "Select a range"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedIssueIds(new Set(
                        selectableIssueIds(sortedIssues, collectionIds)
                          .slice(0, RUN_QUICK_ADD_LIMIT)
                      ))}
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedIssueIds(new Set());
                        setRangeStartId(null);
                      }}
                    >
                      Clear
                    </button>
                  </div>
                )}
              </>
            ) : (
              <Link
                href={`/signup?next=${encodeURIComponent(`/series/${id}?own=1`)}`}
                className="run-quick-add-signup"
              >
                Sign up to mark what you own
              </Link>
            )}
          </div>
        )}

        <SeriesRun
          series={series}
          seriesId={id}
          issues={sortedIssues}
          runView={runView}
          onRunViewChange={changeRunView}
          user={user}
          collectionIds={collectionIds}
          wishlistIds={wishlistIds}
          keyByIssueId={keyByIssueId}
          markingMode={markingMode}
          selectedIssueIds={selectedIssueIds}
          onToggleSelect={toggleIssueSelection}
          onLibraryChange={updateIssueLibrary}
        />
        {mutationError && <p className="series-mutation-error">{mutationError}</p>}

        {/* The house ad used to sit in the second row of the issue grid,
            splitting the run in two. It goes under the run now. */}
        <AdSlot position={SLOT.SERIES_INLINE_1} pageKey={String(id)} className="series-run-ad" />

        <div className="series-public-details">
          <section className="series-public-panel">
            <h2>Who made it</h2>
            <div className="series-creator-columns">
              {[{ label: "Writers", rows: series.top_creators?.writers }, { label: "Artists", rows: series.top_creators?.artists }].map(({ label, rows }) => (
                <div key={label}>
                  <h3>{label}</h3>
                  <ol>{(rows ?? []).slice(0, 3).map((creator) => <li key={creator.slug}><Link href={`/creator/${creator.slug}`}>{creator.name}</Link><span>{creator.issues} issue{creator.issues === 1 ? "" : "s"}</span></li>)}</ol>
                </div>
              ))}
            </div>
          </section>
          {(series.sibling_volumes?.length ?? 0) > 1 && <section className="series-public-panel">
            <h2>Every {series.title} run</h2>
            <div className="series-volume-list">
              {(series.sibling_volumes ?? []).map((volume) => (
                <Link href={`/series/${volume.id}`} key={volume.id} className="series-volume-item">
                  <span><strong>{volume.title} ({volume.year_start_cached || "year unknown"})</strong><small>{volume.issue_count_cached} issues · {volume.year_start_cached || "?"}–{volume.year_end_cached || volume.year_start_cached || "?"}</small></span>
                  <span>{volume.id === series.id ? <em>You&apos;re here</em> : Number(volume.reprint_count) > 0 ? `${Number(volume.reprint_count).toLocaleString("en-US")} reprints` : ""}</span>
                </Link>
              ))}
            </div>
            {Number(series.sibling_volume_count) > (series.sibling_volumes?.length ?? 0) && (
              <Link className="series-all-runs" href={`/search?q=${encodeURIComponent(series.title)}`}>All {series.sibling_volume_count} {series.title} series</Link>
            )}
          </section>}
        </div>

        {markingMode && selectedIssueIds.size > 0 && (
          <div className="run-quick-add-bar" role="region" aria-label="Add selected issues">
            <button type="button" onClick={handleRunAdd} disabled={runAdding}>
              {runAdding
                ? "Adding to your collection..."
                : `Add ${selectedIssueIds.size} to your collection`}
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
