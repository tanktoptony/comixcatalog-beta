"use client";

import { Fragment, Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { libraryViewSearch, readLibraryView, SCROLL_KEY, scrollMemory, scrollToRestore } from "@/lib/libraryViewState";
import { useLibrary } from "@/context/LibraryContext";
import { useAuth } from "@/context/AuthContext";
import { canExportPdf, COLLECTOR_PLUS_REFUSALS } from "@/lib/collectorPlus";
import { getSupabaseClient } from "@/lib/supabase/client";
import { authedFetch } from "@/lib/apiClient";
import { trackEvent } from "@/lib/analytics";
import GradeEditor, { GradeBadge } from "@/components/GradeEditor";
import EmptyState from "@/components/EmptyState";
import FirstRunLibrary from "@/components/FirstRunLibrary";
import ShareCardButton from "@/components/ShareCardButton";
import CatalogLinkPicker from "@/components/CatalogLinkPicker";
import CollectionStatsStrip, { getCollectionStats, PriceChartingCredit } from "@/components/CollectionStatsStrip";
import ValueHistoryChart from "@/components/ValueHistoryChart";
import LibraryMobileBar from "@/components/LibraryMobileBar";
import ListingEditor from "@/components/ListingEditor";
import ListingCompletionPanel from "@/components/ListingCompletionPanel";
import ListingQuickPrice from "@/components/ListingQuickPrice";
import PricesAndSales from "@/components/PricesAndSales";
import CollectionInsightSidebar from "@/components/CollectionInsightSidebar";
import RunCompletionWidget from "@/components/RunCompletionWidget";
import SuggestedCollectors from "@/app/people/SuggestedCollectors";
import MarkSoldButton from "@/components/MarkSoldButton";
import { coverThumb } from "@/lib/coverThumb";
import { readLocal, writeLocal } from "@/lib/localCache";
import { fetchWithRetry } from "@/lib/fetchWithRetry";
import { isOwnedStatus } from "@/lib/collectionStatus";
import { chunk } from "@/lib/chunk";
import { MEMBERSHIP_SALES_OPEN } from "@/lib/membershipSales";
import { normalizePublisherDisplayName } from "@/lib/publisher";
import { isUnlinkedForSale, listingCompleteness } from "@/lib/listingCompleteness";
import { buildLibraryItems, endOfRowIndex, formatRanges, groupLibraryRows, orderLibraryGroups, runWithGaps, shortSeriesTitles } from "@/lib/libraryView";
import PayoutsPrompt from "@/components/PayoutsPrompt";
import SellerToShip from "@/components/SellerToShip";
import CollectionReconcileReview from "@/components/CollectionReconcileReview";
import { issueNumberSuffix, issueNumberText } from "@/lib/issueNumberLabel";
import { isBlankCover } from "@/lib/coverPicks";
import { boxTitle, MAX_MOVE } from "@/lib/boxes";
import { decadeCounts, firstIndexByLetter, GRADE_KINDS, gradeKind, inDecade, titleSortKey } from "@/lib/libraryFilters";
import LibraryFilterBar from "@/components/library/LibraryFilterBar";
import LibraryAlphaBar from "@/components/library/LibraryAlphaBar";
import LibraryToolsMenu from "@/components/library/LibraryToolsMenu";
import LibraryValueBits from "@/components/library/LibraryValueBits";
import LibraryBookDetails, { LibraryBoxMoveControl as BoxMoveControl } from "@/components/library/LibraryBookDetails";
import LibrarySelectBar from "@/components/library/LibrarySelectBar";
import { booksLabel, boxMoveIds, groupState, listIssueIds, listResultMessage, MAX_BULK_LIST_ADDS, saleChangeIds, selectedItems, toggleGroup, toggleId } from "@/lib/librarySelection";
import { useMarketplaceAccess } from "@/lib/useMarketplaceAccess";

// Books per /api/library-hydrate request. The route caps a request at 2,000.
const HYDRATE_CHUNK = 1000;

// What a copy's value depends on. Values saved for another grade are stale.
function gradeKey(g) {
  return `${g.gcd_issue_id}|${g.grade_numeric ?? ""}|${g.slab_company ?? ""}|${g.condition ?? ""}`;
}

// Module-scoped so it survives across component re-mounts within a tab
// (see the user-change-clear logic below for why that's usually right).
// Entries carry a `cachedAt` timestamp and are treated as stale past
// HYDRATION_CACHE_MAX_AGE_MS - added 2026-08-29 after a real incident: a
// tab left open for hours during live backend cover-relinking work cached
// an empty/mid-repair cover result and never re-checked it, since the
// original cache had no expiry at all. The underlying data was correct
// again within seconds (verified live against /api/library-hydrate
// directly), but the browser tab never found out. A hard refresh always
// fixed it (fresh page load = fresh module = empty cache) - this makes
// that automatic instead of requiring one.
const HYDRATION_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
const hydrationCache = new Map();

async function fetchSellerListingData(supabase, userId) {
  const listingRows = [];
  const base = "id, collection_id, price_cents, shipping_cents, accepts_offers, condition, grade_numeric, slab_company, created_at, condition_notes, restored, signed";
  // Newer columns: the defect checklist (migration 0129) and sale columns
  // (0126). Until a migration is applied (42703) read without its columns.
  const tiers = [`${base}, defects, sale_id, regular_price_cents`, `${base}, sale_id, regular_price_cents`, base];
  let tier = 0;
  for (let pageStart = 0; ; pageStart += 1000) {
    const page = () => supabase
      .from("listings")
      .select(tiers[tier])
      .eq("seller_id", userId)
      .in("status", ["draft", "active"])
      .range(pageStart, pageStart + 999);
    let { data, error } = await page();
    while (error?.code === "42703" && tier < tiers.length - 1) {
      tier += 1;
      ({ data, error } = await page());
    }
    if (error) throw error;
    listingRows.push(...(data ?? []));
    if ((data?.length ?? 0) < 1000) break;
  }
  const listings = Object.fromEntries(listingRows.map((listing) => [listing.collection_id, listing]));
  const ids = Object.keys(listings);
  const photoCollectionIds = new Set();
  for (let chunkStart = 0; chunkStart < ids.length; chunkStart += 500) {
    const collectionIds = ids.slice(chunkStart, chunkStart + 500);
    for (let pageStart = 0; ; pageStart += 1000) {
      const { data: photos, error: photoError } = await supabase
        .from("listing_photos").select("collection_id").in("collection_id", collectionIds).range(pageStart, pageStart + 999);
      if (photoError) throw photoError;
      for (const photo of photos ?? []) photoCollectionIds.add(photo.collection_id);
      if ((photos?.length ?? 0) < 1000) break;
    }
  }
  return { listings, photoCollectionIds };
}

function freshCacheEntry(key) {
  const entry = hydrationCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > HYDRATION_CACHE_MAX_AGE_MS) return null;
  return entry.data;
}

// 2026-10-01: the hydration cache is also saved in this browser, per user
// (src/lib/localCache; wiped on sign-out by LibraryContext), so a return
// visit paints titles and covers immediately instead of "…" stubs. Saved
// entries of any age are SHOWN; anything older than
// HYDRATION_CACHE_MAX_AGE_MS is still refetched in the background, which
// keeps the 2026-08-29 fix above intact (stale data is replaced, never
// trusted indefinitely).
function anyCacheEntry(key) {
  return hydrationCache.get(key)?.data ?? null;
}

// After a copy switches version, its value is for the new issue at its
// grade. Values only load for books missing or stale in this cache, so a
// switch back to an issue loaded earlier kept the old version's value.
// Marking it stale (not deleting it) keeps the row painted while it reloads.
function markIssueStale(gcdIssueId) {
  const entry = hydrationCache.get(`gcd-${Number(gcdIssueId)}`);
  if (entry) entry.cachedAt = 0;
}

function loadSavedHydration(userId) {
  hydrationCache.clear();
  if (!userId) return {};
  const saved = readLocal(`hydrate:${userId}`);
  const index = {};
  if (saved && typeof saved === "object") {
    for (const [key, entry] of Object.entries(saved)) {
      if (!entry?.data || !Number.isFinite(entry.cachedAt)) continue;
      hydrationCache.set(key, entry);
      index[key] = entry.data;
    }
  }
  return index;
}

function saveHydration(userId) {
  if (!userId) return;
  writeLocal(`hydrate:${userId}`, Object.fromEntries(hydrationCache));
}

const USER_COVER_UPLOAD_ENABLED = true;

// Which rows a tab shows. A for-sale book is still owned: it stays in the
// Collection tab (with a "For sale" badge) and in its value, and the For
// sale tab is just the subset being sold. Before the marketplace (2026-10-01)
// marking a book for sale silently removed it from Collection.
function inTab(item, tab) {
  if (tab === "owned") return item.status === "owned" || item.status === "for_sale";
  return item.status === tab;
}

function getLibraryHref(item, comic) {
  if (comic?.href) return comic.href;
  if (item?.gcd_issue_id != null) return `/issue/gcd-${item.gcd_issue_id}`;
  if (item?.comic_id != null) return `/comic/${item.comic_id}`;
  return "/library";
}

// Defensive normalize for user_cover_url. Older GradeEditor versions stored
// just the filename (`<uuid>.jpg`) instead of the full Supabase URL, which
// the browser then resolved as a relative path → 404. Existing DB rows were
// backfilled to absolute URLs, but new writes from any unrelated source
// path could regress this - so we normalize at render-time too.
// A copy's grade fields as stored, before any edit made on this page.
function gradeFromItem(item) {
  return {
    grade_numeric: item.grade_numeric ?? null,
    condition: item.condition ?? null,
    slab_company: item.slab_company ?? null,
    slab_cert_number: item.slab_cert_number ?? null,
    notes: item.notes ?? null,
    purchase_price: item.purchase_price ?? null,
    market_value: item.market_value ?? null,
    user_cover_url: USER_COVER_UPLOAD_ENABLED ? (item.user_cover_url ?? null) : null,
    status: item.status,
    open_to_trade: Boolean(item.open_to_trade),
    // Without these the editor opened blank and Save wiped them.
    variant_label: item.variant_label ?? null,
    copy_number: item.copy_number ?? null,
  };
}

function resolveUserCover(value) {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  const supa = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supa) return null;
  // Bare filename: presumed to live at the root of the comic-covers bucket.
  return `${supa}/storage/v1/object/public/comic-covers/${value.replace(/^\/+/, "")}`;
}

const NO_PICKS = new Set();

function makeLibraryKey(item) {
  if (item?.gcd_issue_id != null) return `gcd-${item.gcd_issue_id}`;
  if (item?.comic_id != null) return String(item.comic_id);
  return null;
}

function UnlinkedForSaleNotice({ item, onLink }) {
  if (!isUnlinkedForSale(item)) return null;
  return (
    <div className="library-unlinked-notice">
      <span>Not in the marketplace yet. Link this book to the catalog to list it.</span>
      <button type="button" className="library-row-btn" onClick={onLink}>Link to catalog</button>
    </div>
  );
}

function BoxChip({ item, boxes }) {
  const box = boxes?.find((entry) => entry.id === item.box_id);
  return box ? <span className="box-chip">Box {box.number}</span> : null;
}

// Shared across all three view modes (list/grid/rows) - each computes its
// own totalCount/pageSize (item count for list/grid, group count for rows)
// and renders nothing when everything fits on one page, so a small
// collection never sees pagination chrome it doesn't need.
function PaginationBar({ page, setPage, totalCount, pageSize }) {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  if (totalPages <= 1) return null;
  const clamped = Math.min(page, totalPages);
  return (
    <div className="library-pagination">
      <button
        type="button"
        className="library-pagination-btn"
        onClick={() => setPage((p) => Math.max(1, p - 1))}
        disabled={clamped <= 1}
      >
        ← Prev
      </button>
      <span className="library-pagination-status">
        Page {clamped} of {totalPages}
      </span>
      <button
        type="button"
        className="library-pagination-btn"
        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
        disabled={clamped >= totalPages}
      >
        Next →
      </button>
    </div>
  );
}

export default function LibraryPage() {
  // useSearchParams below requires a Suspense boundary in Next 15+ for static
  // rendering. Without this, `next build` fails with a CSR-bailout prerender error.
  return (
    <Suspense fallback={null}>
      <LibraryPageContent />
    </Suspense>
  );
}

function LibraryPageContent() {
  const { allowed: marketplaceAllowed, signedIn: marketplaceSignedIn, loading: marketplaceAccessLoading } = useMarketplaceAccess();
  const { collections, loading, loadError, refreshLibrary, removeFromCollection, addToCollection, wishlistIds } = useLibrary();
  const { user, profile, loading: authLoading, hasSupporterPerks, profileLoading } = useAuth();
  const supabase = getSupabaseClient();

  const router = useRouter();
  const searchParams = useSearchParams();
  const justAddedIds = useMemo(() => new Set(
    String(searchParams.get("added") || "").split(",").map((id) => id.trim()).filter(Boolean)
  ), [searchParams]);

  // Tab, sort, search, publisher and page come from the URL and are written
  // back to it (src/lib/libraryViewState.js), so Back from an issue page
  // lands on the same view. ?tab=wishlist is also the footer's deep link.
  const [initialView] = useState(() => readLibraryView(searchParams));
  const [tab, setTab] = useState(initialView.tab);
  const [saleToast, setSaleToast] = useState("");

  async function saleRecorded() {
    setSaleToast("Recorded. Moved to your sold history.");
    window.setTimeout(() => setSaleToast(""), 4500);
    await refreshLibrary({ background: true });
  }

  // Phase 3 unify - preview mode. URL `?view=public` (or localStorage memory
  // of the last choice) flips the library into a render that mirrors what
  // visitors see at /u/<username>: management chrome hidden (no CSV upload,
  // no inline GradeEditor, no Add Comic button, no catalog-linking panel),
  // stats clamped to public visibility per the owner's privacy toggles.
  // The toggle button at the top of the header lets the owner round-trip.
  // Initialize deterministically so server + initial client render match.
  // The previous version read localStorage in the useState initializer,
  // which only exists on the client - server returned "manage", client
  // could return "public", and React hydration would scream. Now we always
  // start at "manage" and sync from URL/storage in an effect on mount.
  const [previewMode, setPreviewMode] = useState("manage");
  const isPublicPreview = previewMode === "public";

  // Sync after mount: URL ?view= overrides stored preference. This is a
  // deliberate one-time read of browser-only state (URL/localStorage) -
  // see the comment above previewMode's declaration for why this can't be
  // a lazy useState initializer instead (that shape previously caused a
  // server/client hydration mismatch, since window doesn't exist on the
  // server render pass).
  useEffect(() => {
    const param = searchParams.get("view");
    if (param === "public" || param === "manage") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPreviewMode(param);
      return;
    }
    const stored = window.localStorage.getItem("library-view-mode");
    if (stored === "public" || stored === "manage") {
      setPreviewMode(stored);
    }
    // searchParams is intentionally not in deps - we only want the URL/
    // storage handshake on initial mount. Manual toggles update state
    // directly via setPreviewMode in the tab onClick handlers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist the last choice so a refresh keeps the same mode.
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem("library-view-mode", previewMode);
  }, [previewMode]);
  // Phase 2 auto-market-values keyed by user_collections.id. Empty until
  // /api/library-hydrate returns market_values for the current grade signals
  // (or the browser's saved copy loads, below).
  // Shape: { [collection_id]: { value, sample_size, fallback, bucket_used,
  //   newest_comp_date, oldest_comp_date } }
  const [marketValues, setMarketValues] = useState({});
  // collection_id -> the grade a value was requested for, this visit.
  const asking = useRef(new Map());
  const [comicIndex, setComicIndex] = useState(() => {
    const initial = {};
    for (const key of hydrationCache.keys()) {
      const data = freshCacheEntry(key);
      if (data) initial[key] = data;
    }
    return initial;
  });

  // hydrationCache is module-scoped and survives navigation/sign-out, which
  // means a previous account's hydrated covers can flash before the new
  // user's data loads. Wipe it whenever the active user changes - adjusted
  // during render (React's documented pattern for "reset state when an
  // identity prop changes") rather than in an effect, so there's no extra
  // stale-cache render in between. hydrationCache.clear() is idempotent, so
  // it's safe to run from render.
  //
  // On a user change it now reloads that user's saved copy (if any) in
  // place of the wiped cache, so covers paint before the refetch returns.
  const [lastHydrationUserId, setLastHydrationUserId] = useState(null);
  if (lastHydrationUserId !== (user?.id ?? null)) {
    setLastHydrationUserId(user?.id ?? null);
    setComicIndex(loadSavedHydration(user?.id ?? null));
    setMarketValues(readLocal(`hydrate:mv:${user?.id}`) ?? {});
  }
  const [mobileValueOpen, setMobileValueOpen] = useState(false);
  const [gradeData, setGradeData] = useState({});

  const [search, setSearch] = useState(initialView.q);
  const [shareCopied, setShareCopied] = useState(false);
  // Duplicates panel - collapsed by default to stay out of the way; expands
  // on click so users who don't have dupes never see clutter.
  const [dupesOpen, setDupesOpen] = useState(false);
  // Wantlist export busy flag (separate from the full-collection csv export
  // so the two buttons can spin independently).
  const [wantlistExporting, setWantlistExporting] = useState(false);
  // Catalog-link state upgrades local-only `comics` rows
  // to canonical `gcd_issue_id` rows. Audit is on-demand (button click), not
  // automatic, because the matcher does several round-trips and we don't
  // want to fire it on every library page load.
  const [catalogAudit, setCatalogAudit] = useState(null); // {summary, entries} | null
  const [catalogAuditing, setCatalogAuditing] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogApplying, setCatalogApplying] = useState(false);
  const [catalogResult, setCatalogResult] = useState(null);
  // Picker modal state - holds the entry being resolved (one of the audit's
  // entries[] items). Null = modal closed.
  const [pickerEntry, setPickerEntry] = useState(null);

  function handleShare() {
    if (!profile?.username) return;
    const url = `${window.location.origin}/u/${profile.username}`;
    navigator.clipboard.writeText(url).then(() => {
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2000);
    });
  }
  const [publisherFilter, setPublisherFilter] = useState(initialView.pub);
  const [boxFilter, setBoxFilter] = useState(initialView.box);
  const [decadeFilter, setDecadeFilter] = useState(initialView.dec);
  const [gradeFilter, setGradeFilter] = useState(initialView.grade);
  const [boxes, setBoxes] = useState(null);
  const [bulkTarget, setBulkTarget] = useState("none");
  const [bulkMoving, setBulkMoving] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const [bulkError, setBulkError] = useState("");
  const [sortBy, setSortBy] = useState(initialView.sort);

  useEffect(() => {
    if (authLoading || !user) { // eslint-disable-next-line react-hooks/set-state-in-effect
      setBoxes(null); return; }
    let active = true;
    authedFetch("/api/boxes", { cache: "no-store" }).then(async (response) => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not load boxes.");
      if (active) setBoxes(data.boxes || []);
    }).catch((err) => { console.error("Box load failed:", err); if (active) setBoxes(null); });
    return () => { active = false; };
  }, [authLoading, user]);

  async function reloadBoxes() {
    if (!user) return;
    const response = await authedFetch("/api/boxes", { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not load boxes.");
    setBoxes(data.boxes || []);
  }

  async function moveBook(collectionId, boxId) {
    const response = await authedFetch("/api/boxes/move", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ collection_ids: [collectionId], box_id: boxId }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not move book.");
    await refreshLibrary({ background: true }); await reloadBoxes();
  }

  async function moveFilteredBooks() {
    if (!boxes || !filteredItems.length || bulkTarget === "new") return;
    setBulkMoving(true); setBulkError(""); setBulkMessage("");
    try {
      for (const ids of chunk(filteredItems.map((item) => item.id), MAX_MOVE)) {
        const response = await authedFetch("/api/boxes/move", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ collection_ids: ids, box_id: bulkTarget === "none" ? null : bulkTarget }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Could not move books.");
      }
      await refreshLibrary({ background: true }); await reloadBoxes();
      const target = boxes.find((box) => box.id === bulkTarget);
      setBulkMessage(`Moved ${filteredItems.length === 1 ? "1 book" : `${filteredItems.length} books`}${target ? ` to ${boxTitle(target)}` : " out of boxes"}.`);
    } catch (err) { setBulkError(err.message || "Could not move books."); } finally { setBulkMoving(false); }
  }
  const [viewMode, setViewMode] = useState("shelf");
  const [openSeries, setOpenSeries] = useState(initialView.open || "");
  const [detailItemId, setDetailItemId] = useState(null);
  const [detailSourceItems, setDetailSourceItems] = useState([]);
  const shelfGridRef = useRef(null);
  const [shelfColumns, setShelfColumns] = useState(1);
  useEffect(() => {
    const onPopState = () => setOpenSeries(new URLSearchParams(window.location.search).get("open") || "");
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  // Persist view choice in localStorage. The v2 key makes Series the default
  // once for existing members.
  // Deliberately NOT a lazy useState initializer - same server/client
  // hydration mismatch risk documented above for previewMode (window
  // doesn't exist during the server render pass), so this reads localStorage
  // in an effect after mount instead.
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem("library-view-v2");
      if (stored === "list" || stored === "grid" || stored === "shelf" || stored === "rows") {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setViewMode(stored === "rows" ? "shelf" : stored);
      }
    } catch {}
  }, []);
  const updateViewMode = (next) => {
    if (next !== viewMode) setPage(1);
    setViewMode(next);
    try { window.localStorage.setItem("library-view-v2", next === "rows" ? "shelf" : next); } catch {}
  };
  // Pagination - the Workshop used to render every filtered item in one
  // shot regardless of collection size, which stopped being manageable once
  // a collection ran into the hundreds. list/grid paginate by item count;
  // rows paginate by series-group count instead (a group's issues shouldn't
  // split across pages just because the item count crossed a boundary).
  // One shared `page` cursor across all three view modes - each view mode's
  // render block computes its own page count from its own denominator, so
  // switching view modes doesn't need to reconcile different units, it just
  // clamps back to page 1 on the same effect that resets it for filters.
  const LIBRARY_PAGE_SIZE = 24;
  const LIBRARY_ROWS_PAGE_SIZE = 20;
  const LIBRARY_SHELF_PAGE_SIZE = 48;
  const [page, setPage] = useState(initialView.page);
  // Track expanded series in Rows view. Keyed by series-group key.
  const [expandedSeries, setExpandedSeries] = useState(() => new Set());
  const toggleSeriesExpanded = (key) =>
    setExpandedSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const [pdfExporting, setPdfExporting] = useState(false);
  const [csvExporting, setCsvExporting] = useState(false);
  // Capture the upgrade flag once at mount. After router.replace() strips the
  // query param (in the effect below), this state still holds - so the banner
  // stays visible until the user dismisses it.
  const [upgradeBanner, setUpgradeBanner] = useState(() => {
    const flag = searchParams.get("upgrade");
    if (flag === "success" || flag === "cancelled") return flag;
    return null;
  });

  // Strip the ?upgrade=… query param after mount so refreshes don't keep
  // re-firing the banner. The initial banner value comes from the lazy
  // useState initializer above (it reads searchParams once at mount), so the
  // banner stays visible until the user dismisses it even after replace().
  useEffect(() => {
    const flag = searchParams.get("upgrade");
    if (flag === "success" || flag === "cancelled") {
      if (flag === "success") trackEvent("pro_upgrade");
      router.replace("/library", { scroll: false });
    }
  }, [searchParams, router]);

  function offerCollectorPlus(message) {
    if (window.confirm(`${message} See Collector+?`)) router.push("/upgrade");
  }

  async function handleExportPdf() {
    if (!user) return;
    // Collector+ once memberships are on sale (accounts from before then keep it).
    if (!profileLoading && !canExportPdf({ perks: hasSupporterPerks, createdAt: user.created_at })) {
      offerCollectorPlus(COLLECTOR_PLUS_REFUSALS.pdf);
      return;
    }
    setPdfExporting(true);
    try {
      const res = await authedFetch("/api/export/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 403 && err.upgrade) offerCollectorPlus(err.error);
        else alert(err.error || "PDF generation failed");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `comixcatalog-collection-${new Date().toISOString().split("T")[0]}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      trackEvent("pdf_export");
    } catch {
      alert("PDF export failed. Please try again.");
    } finally {
      setPdfExporting(false);
    }
  }

  async function handleCatalogAudit() {
    if (!user) return;
    setCatalogAuditing(true);
    setCatalogResult(null);
    try {
      const res = await authedFetch(
        "/api/library/catalog-link",
        { cache: "no-store" }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "Audit failed");
        return;
      }
      const data = await res.json();
      setCatalogAudit(data);
      setCatalogOpen(true);
    } catch {
      alert("Audit failed. Please try again.");
    } finally {
      setCatalogAuditing(false);
    }
  }

  async function handleApplyConfidentLinks() {
    if (!user || !catalogAudit) return;
    const confident = catalogAudit.entries.filter((e) => e.status === "confident");
    if (confident.length === 0) return;
    const ok = window.confirm(
      `Link ${confident.length} book${confident.length === 1 ? "" : "s"} to our catalog? ` +
      `This unlocks story arc badges, run completion, and future automatic valuation for these books.`
    );
    if (!ok) return;
    setCatalogApplying(true);
    try {
      const res = await authedFetch("/api/library/catalog-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          links: confident.map((e) => ({
            collection_id: e.collection_id,
            gcd_issue_id: e.candidate.gcd_issue_id,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "Link failed");
        return;
      }
      setCatalogResult(data);
      // Re-fetch the library so badges and counts re-evaluate against the
      // newly-linked rows. Without this the user has to refresh manually.
      await refreshLibrary?.();
      // Re-audit so confident list is now empty.
      await handleCatalogAudit();
    } catch {
      alert("Apply failed. Please try again.");
    } finally {
      setCatalogApplying(false);
    }
  }

  // Unlink action - removes a GCD-linked row from user_collections so the
  // user can re-add it via search if they want a different match. Soft "undo"
  // for a bad catalog-link choice. We don't try to convert it back to a
  // local `comics` row because (a) we'd be reconstructing data from GCD that
  // would just match the same way next time, (b) clean delete is the least
  // surprising behavior. Their `user_cover_url` photo is lost with the row,
  // which is the trade-off for keeping this simple.
  async function handleUnlinkRow(item) {
    if (!item?.id) return;
    const label = `${item.comic?.title ?? "this book"}${item.comic?.issueNumber ? ` ${issueNumberText(item.comic.issueNumber)}` : ""}`;
    const ok = window.confirm(
      `Unlink ${label} from the catalog?\n\n` +
      `This removes the row from your collection entirely. If you uploaded a photo of your copy, it'll be lost. ` +
      `You can re-add the book via search anytime.`
    );
    if (!ok) return;
    try {
      const result = await removeFromCollection?.(item.libraryKey ?? item.id, { rowId: item.id });
      if (result?.ok === false) throw new Error(result.error || "Unlink failed");
      // re-run the audit so the panel reflects the unlinked state
      if (catalogAudit) await handleCatalogAudit();
    } catch (err) {
      console.error("Unlink failed:", err);
      alert("Unlink failed. Please try again.");
    }
  }

  async function handleApplySingleLink(collection_id, gcd_issue_id) {
    if (!user) return;
    try {
      const res = await authedFetch("/api/library/catalog-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          links: [{ collection_id, gcd_issue_id }],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "Link failed");
        return;
      }
      if (data.linked > 0) {
        setCatalogResult({ linked: data.linked, skipped: data.skipped, errors: data.errors });
        await refreshLibrary?.();
        await handleCatalogAudit();
        setPickerEntry(null);
      } else if (data.errors?.[0]?.reason === "collision") {
        alert(
          "Couldn't link - you already have another row pointing at this catalog entry. " +
          "Remove one of them first if you didn't mean to track this book twice."
        );
      } else {
        alert(data.errors?.[0]?.message || "Link failed");
      }
    } catch {
      alert("Link failed. Please try again.");
    }
  }

  async function handleExportWantlist() {
    if (!user) return;
    setWantlistExporting(true);
    try {
      const res = await authedFetch("/api/export/wantlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "Wantlist export failed");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `comixcatalog-wantlist-${new Date().toISOString().split("T")[0]}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      alert("Wantlist export failed. Please try again.");
    } finally {
      setWantlistExporting(false);
    }
  }

  async function handleExportCsv() {
    if (!user) return;
    setCsvExporting(true);
    try {
      const res = await authedFetch("/api/export/csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "CSV export failed");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `comixcatalog-collection-${new Date().toISOString().split("T")[0]}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      alert("CSV export failed. Please try again.");
    } finally {
      setCsvExporting(false);
    }
  }

  // The database turns a for_sale status into a marketplace listing; this
  // fills in its cover and refreshes /marketplace right away. Best effort:
  // the marketplace catches up on its own within ten minutes if it fails.
  function syncListings() {
    return authedFetch("/api/listings/sync", { method: "POST" }).catch((err) =>
      console.warn("Listing sync failed:", err)
    );
  }

  // Your own marketplace listings, keyed by collection row, so for-sale
  // books get an "Edit listing" button (price, shipping, notes). RLS lets a
  // seller read their own listings; edits go through /api/listings/:id.
  const [myListings, setMyListings] = useState({});
  const [editing, setEditing] = useState(null);
  const [completingId, setCompletingId] = useState(null);
  const [photoCollectionIds, setPhotoCollectionIds] = useState(new Set());
  const [completionFilter, setCompletionFilter] = useState(() => searchParams.get("completion") || "all");
  const [saleNotice, setSaleNotice] = useState("");
  const forSaleSignature = useMemo(
    () => collections.filter((c) => c.status === "for_sale").map((c) => c.id).sort().join(","),
    [collections]
  );
  useEffect(() => {
    // Nothing listed: leave the map alone; the button only shows on
    // for-sale rows, so stale entries never render.
    if (!user?.id || !forSaleSignature) return;
    let cancelled = false;
    fetchSellerListingData(supabase, user.id)
      .then(({ listings, photoCollectionIds: photos }) => {
        if (cancelled) return;
        setMyListings(listings);
        setPhotoCollectionIds(photos);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("Loading your listings failed:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, forSaleSignature, supabase]);

  const completeness = useMemo(
    () => listingCompleteness(collections, myListings, photoCollectionIds),
    [collections, myListings, photoCollectionIds]
  );

  async function reloadMyListings() {
    if (!user?.id) return;
    const fresh = await fetchSellerListingData(supabase, user.id).catch(() => null);
    if (!fresh) return;
    setMyListings(fresh.listings);
    setPhotoCollectionIds(fresh.photoCollectionIds);
  }

  function updateListing(collectionId, listing) {
    setMyListings((prev) => ({ ...prev, [collectionId]: { ...prev[collectionId], ...listing } }));
  }

  // Wantlist books someone is selling: "2 for sale from $12". Reads the
  // same cached listing feed as /marketplace, only while the wantlist tab
  // is open. Your own listings don't count.
  const [forSaleByIssue, setForSaleByIssue] = useState({});
  useEffect(() => {
    if (tab !== "wishlist") return;
    let cancelled = false;
    fetch("/api/marketplace")
      .then((r) => (r.ok ? r.json() : { listings: [] }))
      .then(({ listings = [] }) => {
        if (cancelled) return;
        const out = {};
        for (const l of listings) {
          if (l.seller && l.seller === profile?.username) continue;
          const id = Number(l.gcdIssueId);
          const v = l.price ?? null;
          const cur = out[id] ?? { n: 0, min: null };
          cur.n += 1;
          if (v != null && (cur.min == null || v < cur.min)) cur.min = v;
          out[id] = cur;
        }
        for (const v of Object.values(out)) {
          v.label = `${v.n} for sale${v.min != null ? ` from $${Math.round(v.min).toLocaleString("en-US")}` : ""}`;
        }
        setForSaleByIssue(out);
      })
      .catch((err) => console.warn("Wantlist for-sale lookup failed:", err));
    return () => {
      cancelled = true;
    };
  }, [tab, profile?.username]);

  async function toggleForSale(item) {
    if (item.status !== "for_sale" && marketplaceSignedIn && !marketplaceAccessLoading && !marketplaceAllowed) return;
    const newStatus = item.status === "for_sale" ? "owned" : "for_sale";
    const { error } = await supabase
      .from("user_collections")
      .update({ status: newStatus })
      .eq("id", item.id);

    if (error) {
      console.error("Sale toggle error:", error);
      return;
    }
    await syncListings();
    await refreshLibrary?.({ background: true });
    if (newStatus === "for_sale") {
      const fresh = await fetchSellerListingData(supabase, user.id).catch(() => ({ listings: {}, photoCollectionIds: new Set() }));
      setMyListings(fresh.listings);
      setPhotoCollectionIds(fresh.photoCollectionIds);
      const listings = fresh.listings;
      if (listings[item.id]) setCompletingId(item.id);
    } else if (completingId === item.id) {
      setCompletingId(null);
    }
  }

  // Marketplace: list (or unlist) every owned book in one go. Each listed
  // book shows up on /marketplace and on its issue page as open to offers.
  const [bulkSaleBusy, setBulkSaleBusy] = useState(false);
  async function setAllForSale(listing) {
    if (!user?.id) return;
    if (listing && marketplaceSignedIn && !marketplaceAccessLoading && !marketplaceAllowed) return;
    const from = listing ? "owned" : "for_sale";
    const to = listing ? "for_sale" : "owned";
    const count = collections.filter((c) => c.status === from).length;
    if (count === 0) return;
    const ok = window.confirm(
      listing
        ? `List all ${count} books in your collection for sale? Priced listings with a photo show on the marketplace front page. You can add those details from your For sale tab.`
        : `Take all ${count} books off sale? They stay in your collection.`
    );
    if (!ok) return;
    setBulkSaleBusy(true);
    try {
      const { error } = await supabase
        .from("user_collections")
        .update({ status: to })
        .eq("user_id", user.id)
        .eq("status", from);
      if (error) {
        console.error("Bulk sale update failed:", error);
        alert("Couldn't update your listings. Please try again.");
        return;
      }
      await syncListings();
      await refreshLibrary?.({ background: true });
      if (listing) {
        const fresh = await fetchSellerListingData(supabase, user.id).catch(() => null);
        if (fresh) {
          setMyListings(fresh.listings);
          setPhotoCollectionIds(fresh.photoCollectionIds);
        }
        setSaleNotice(`${count} book${count === 1 ? "" : "s"} listed. Add a price and photo to show them on the marketplace front page.`);
      }
    } finally {
      setBulkSaleBusy(false);
    }
  }

  // Pick several books and act on them at once (Dec 28, 2026). `picked` holds
  // collection row ids for one tab: switching tabs starts empty, and
  // `pickedItems` drops a book removed elsewhere.
  const [selecting, setSelecting] = useState(false);
  const [pickState, setPickState] = useState(() => ({ tab: null, ids: NO_PICKS }));
  const picked = pickState.tab === tab ? pickState.ids : NO_PICKS;
  function setPicked(update) {
    setPickState((current) => {
      const base = current.tab === tab ? current.ids : NO_PICKS;
      return { tab, ids: typeof update === "function" ? update(base) : update };
    });
  }
  const pickedItems = useMemo(() => selectedItems(collections, picked), [collections, picked]);
  function stopSelecting() { setSelecting(false); setPicked(new Set()); }

  async function bulkMove(boxId) {
    const ids = boxMoveIds(pickedItems);
    for (const part of chunk(ids, MAX_MOVE)) {
      const response = await authedFetch("/api/boxes/move", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ collection_ids: part, box_id: boxId }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not move those books.");
    }
    await refreshLibrary({ background: true }); await reloadBoxes();
    const target = (boxes || []).find((box) => box.id === boxId);
    return `Moved ${booksLabel(ids.length)}${target ? ` to ${boxTitle(target)}` : " out of boxes"}.`;
  }

  async function bulkSale(toSale) {
    if (toSale && marketplaceSignedIn && !marketplaceAccessLoading && !marketplaceAllowed) return "";
    const ids = saleChangeIds(pickedItems, toSale);
    if (!ids.length) return "";
    for (const part of chunk(ids, 500)) {
      const { error } = await supabase
        .from("user_collections")
        .update({ status: toSale ? "for_sale" : "owned" })
        .eq("user_id", user.id)
        .eq("status", toSale ? "owned" : "for_sale")
        .in("id", part);
      if (error) throw new Error("Couldn't update those books. Try again.");
    }
    await syncListings();
    await refreshLibrary?.({ background: true });
    if (toSale) {
      const fresh = await fetchSellerListingData(supabase, user.id).catch(() => null);
      if (fresh) { setMyListings(fresh.listings); setPhotoCollectionIds(fresh.photoCollectionIds); }
      return `${booksLabel(ids.length)} up for sale. Add a price and photos from your For sale tab.`;
    }
    return `${booksLabel(ids.length)} taken off sale. ${ids.length === 1 ? "It stays" : "They stay"} in your collection.`;
  }

  async function bulkAddToList(list) {
    if (!list) throw new Error("Pick a list.");
    const issueIds = listIssueIds(pickedItems).slice(0, MAX_BULK_LIST_ADDS);
    const skipped = pickedItems.filter((item) => !(Number(item.gcd_issue_id) > 0)).length;
    let added = 0; let already = 0; let failed = 0;
    for (const issue of issueIds) {
      const response = await authedFetch(`/api/lists/${list.id}/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ issue }) }).catch(() => null);
      if (response?.ok) added += 1;
      else if (response?.status === 409) {
        const body = await response.json().catch(() => ({}));
        if (/already on this list/i.test(body.error || "")) already += 1;
        else { failed += issueIds.length - added - already; break; }
      } else failed += 1;
    }
    return listResultMessage({ added, already, failed, skipped, title: list.title });
  }

  async function bulkRemove() {
    const rows = [...pickedItems];
    let removed = 0; let failed = 0;
    for (const row of rows) {
      const result = await removeFromCollection?.(makeLibraryKey(row) ?? row.id, { rowId: row.id }).catch(() => ({ ok: false }));
      if (result?.ok === false) failed += 1; else removed += 1;
    }
    setPicked(new Set());
    if (failed) throw new Error(`Removed ${booksLabel(removed)}. ${booksLabel(failed)} couldn't be removed; try again.`);
    return `Removed ${booksLabel(removed)}.`;
  }

  // collection_id -> the grade its value was worked out for. Saved beside the
  // values (hydrate:mvk) so a copy regraded elsewhere, e.g. on its issue page,
  // is asked about again instead of keeping the old grade's value.
  const valuedAs = useRef({ userId: null, keys: new Map() });
  function valuedKeys() {
    const id = user?.id ?? null;
    if (valuedAs.current.userId !== id) {
      valuedAs.current = { userId: id, keys: new Map(Object.entries((id && readLocal(`hydrate:mvk:${id}`)) || {})) };
    }
    return valuedAs.current.keys;
  }
  function saveValuedKeys() {
    if (user?.id) writeLocal(`hydrate:mvk:${user.id}`, Object.fromEntries(valuedKeys()));
  }

  const librarySignature = useMemo(() => {
    const keys = [];
    for (const item of collections) {
      const key = makeLibraryKey(item);
      if (key) keys.push(key);
    }
    keys.sort();
    return keys.join("|");
  }, [collections]);

  // Bumped 30s after a hydration batch fails every retry, so the effect runs
  // again for whatever is still missing instead of leaving "…" stubs up.
  const [hydrateRetryTick, setHydrateRetryTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;

    async function loadLibraryItems() {
      const uniqueKeys = librarySignature ? librarySignature.split("|") : [];

      if (uniqueKeys.length === 0) {
        setComicIndex({});
        return;
      }

      // Merge cache into existing state instead of replacing it. Replacing on
      // every signature change blanks out items that were hydrated mid-session
      // but happened to roll out of `hydrationCache` (e.g. via a tab swap) -
      // which is what made fresh wishlist/collection adds appear missing on
      // the library page until a reload re-fetched them.
      const missingKeys = new Set();
      const cachedAdditions = {};
      for (const key of uniqueKeys) {
        const cached = anyCacheEntry(key);
        if (cached) cachedAdditions[key] = cached;
        if (!freshCacheEntry(key)) missingKeys.add(key);
      }
      setComicIndex((prev) => ({ ...prev, ...cachedAdditions }));

      if (missingKeys.size === 0) return;

      const comicIds = [];
      const gcdIds = [];
      for (const key of missingKeys) {
        if (key.startsWith("gcd-")) {
          const n = Number(key.slice(4));
          if (!Number.isNaN(n)) gcdIds.push(n);
        } else {
          comicIds.push(key);
        }
      }

      // Build collection_grades payload - Phase 2 auto-valuation needs the
      // per-item grade signal to look up matching comps. Only items that have
      // a gcd_issue_id can be valued (no comps for local-only `comic_id`s).
      const collectionGrades = collections
        .filter((c) => c.gcd_issue_id != null)
        .map((c) => ({
          collection_id: c.id,
          gcd_issue_id: Number(c.gcd_issue_id),
          grade_numeric: c.grade_numeric ?? null,
          slab_company: c.slab_company ?? null,
          condition: c.condition ?? null,
        }));

      // One request per HYDRATE_CHUNK books, sent one after another, so a big
      // library fills in batch by batch and no request is huge. The route
      // rejects more than 2,000 ids per call (audit S5a).
      const keyBatches = chunk(
        [...gcdIds.map((n) => ({ gcd: n })), ...comicIds.map((id) => ({ comic: id }))],
        HYDRATE_CHUNK
      );
      try {
        for (const batch of keyBatches) {
          if (cancelled) return;
          const batchGcd = batch.filter((k) => k.gcd != null).map((k) => k.gcd);
          const batchComic = batch.filter((k) => k.comic != null).map((k) => k.comic);
          const gcdSet = new Set(batchGcd);
          const body = JSON.stringify({
            comic_ids: batchComic,
            gcd_issue_ids: batchGcd,
            collection_grades: collectionGrades.filter((g) => gcdSet.has(g.gcd_issue_id)),
          });
          const res = await fetchWithRetry(
            () => fetch("/api/library-hydrate", { method: "POST", headers: { "Content-Type": "application/json" }, body }),
            { isCancelled: () => cancelled }
          );
          if (cancelled) return;
          if (!res) {
            console.error("library-hydrate failed after retries; trying again in 30s");
            retryTimer = setTimeout(() => setHydrateRetryTick((t) => t + 1), 30000);
            return;
          }

          const data = await res.json();
          const raw = data.items ?? {};

          const fresh = {};
          for (const [key, item] of Object.entries(raw)) {
            const normalized = {
              ...item,
              publisher: normalizePublisherDisplayName(item.publisher),
              rawPublisher: item.publisher ?? "Unknown Publisher",
              cover: item.cover || "/fallback-cover.png",
            };
            fresh[key] = normalized;
            hydrationCache.set(key, { data: normalized, cachedAt: Date.now() });
          }

          saveHydration(user?.id);
          if (!cancelled) {
            setComicIndex((prev) => ({ ...prev, ...fresh }));
            if (data.market_values && typeof data.market_values === "object") {
              for (const g of collectionGrades) {
                if (data.market_values[g.collection_id] !== undefined) valuedKeys().set(g.collection_id, gradeKey(g));
              }
              saveValuedKeys();
              setMarketValues((prev) => {
                const next = { ...prev, ...data.market_values };
                if (user?.id) writeLocal(`hydrate:mv:${user.id}`, next);
                return next;
              });
            }
          }
        }
      } catch (err) {
        console.error("Failed to load library items", err);
      }
    }

    loadLibraryItems();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [librarySignature, hydrateRetryTick]);

  // Values are per copy, not per book. The hydration above only asks about
  // books it hasn't seen, so a second copy of a book already on screen, or a
  // copy whose grade changed, never got a value: no Worth line, and the
  // total skipped it (Adam, 2026-11-21: "Copy 2 has no Worth line and the
  // total stayed $188"). This asks the same route about exactly those
  // copies. The route returns an entry for every copy it's sent, priced or
  // not, so a copy is asked about once per grade, never on every visit.
  const valueRows = useMemo(
    () =>
      collections
        .filter((c) => c.gcd_issue_id != null)
        .map((c) => ({
          collection_id: c.id,
          gcd_issue_id: Number(c.gcd_issue_id),
          grade_numeric: c.grade_numeric ?? null,
          slab_company: c.slab_company ?? null,
          condition: c.condition ?? null,
        })),
    [collections]
  );
  useEffect(() => {
    const keys = valuedKeys();
    const pending = [];
    for (const g of valueRows) {
      // Valued at this grade already, and the value is still here.
      if (keys.get(g.collection_id) === gradeKey(g) && marketValues[g.collection_id] !== undefined) continue;
      // A book not hydrated yet gets its values from the hydration request.
      if (!comicIndex[`gcd-${g.gcd_issue_id}`]) continue;
      // Asked already this visit; the answer is on its way.
      if (asking.current.get(g.collection_id) === gradeKey(g)) continue;
      pending.push(g);
    }
    if (pending.length === 0) return;
    for (const g of pending) asking.current.set(g.collection_id, gradeKey(g));
    // Not cancelled on re-run: the copies are already marked as asked, so a
    // dropped answer would leave them without a value until the next visit.
    (async () => {
      for (const batch of chunk(pending, HYDRATE_CHUNK)) {
        const res = await fetchWithRetry(() =>
          fetch("/api/library-hydrate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              comic_ids: [],
              gcd_issue_ids: [...new Set(batch.map((g) => g.gcd_issue_id))],
              collection_grades: batch,
            }),
          })
        );
        const data = res ? await res.json().catch(() => null) : null;
        if (!data?.market_values) {
          console.error("copy values failed; they'll be asked for again on the next change");
          for (const g of batch) asking.current.delete(g.collection_id);
          continue;
        }
        for (const g of batch) {
          // Regraded again while this was in flight: that newer ask wins.
          if (asking.current.get(g.collection_id) !== gradeKey(g)) delete data.market_values[g.collection_id];
          else valuedKeys().set(g.collection_id, gradeKey(g));
        }
        saveValuedKeys();
        setMarketValues((prev) => {
          const next = { ...prev, ...data.market_values };
          if (user?.id) writeLocal(`hydrate:mv:${user.id}`, next);
          return next;
        });
      }
    })();
  }, [valueRows, comicIndex, marketValues, user?.id]);

  // All-status hydrated view of the collection - used by the unified stats
  // strip and insight sidebar, which need owned/wantlist/for_sale counts
  // simultaneously. Separate from libraryItems (tab-filtered) which the grid
  // consumes.
  const allHydrated = useMemo(() => {
    return collections.map((item) => {
      const key = makeLibraryKey(item);
      const comic = key ? comicIndex[key] : null;
      return {
        ...item,
        comic: comic
          ? { title: comic.title, publisher: comic.publisher, year: comic.year }
          : null,
      };
    });
  }, [collections, comicIndex]);

  const libraryItems = useMemo(() => {
    return buildLibraryItems(collections, comicIndex, tab).map((item) => ({
      ...item,
      comic: {
        ...item.comic,
        href: getLibraryHref(item, item.hydrated ? item.comic : null),
      },
    }));
  }, [collections, tab, comicIndex]);

  // Listed books for the Prices and sales panel: listing + title + the
  // value shown in the library (the guide for "percent of guide").
  const saleEntries = useMemo(() => {
    if (tab !== "for_sale") return [];
    const out = [];
    for (const item of libraryItems) {
      const listing = myListings[item.id];
      if (!listing) continue;
      const own = Number(item.market_value);
      out.push({
        ...listing,
        title: item.comic?.title || "Untitled",
        issue: issueNumberText(item.comic?.issueNumber).replace(/^#/, ""),
        guide: own > 0 ? own : marketValues?.[item.id]?.value ?? null,
      });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }, [tab, libraryItems, myListings, marketValues]);

  const availablePublishers = useMemo(() => {
    const counts = {};
    for (const item of libraryItems) {
      const publisher = normalizePublisherDisplayName(item.comic?.publisher);
      counts[publisher] = (counts[publisher] || 0) + 1;
    }
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));
  }, [libraryItems]);

  const availableDecades = useMemo(
    () => decadeCounts(libraryItems.map((item) => item.comic?.year)),
    [libraryItems]
  );

  // Grade as it stands on this page (an edit made here counts at once).
  const gradeCounts = useMemo(() => {
    if (tab === "wishlist") return null;
    const counts = { slab: 0, raw: 0, none: 0 };
    for (const item of libraryItems) counts[gradeKind(gradeData[item.id] ?? item)] += 1;
    return GRADE_KINDS.map(([value, label]) => ({ value, label, count: counts[value] }));
  }, [libraryItems, gradeData, tab]);

  // Era-focus / top-publishers / slab-ratio used to be computed here.
  // CollectionInsightSidebar now owns that math - same logic, single source.

  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  const filteredItems = useMemo(() => {
    let result = [...libraryItems];

    if (justAddedIds.size) {
      result = result.filter((item) => justAddedIds.has(String(item.id)));
    }

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      result = result.filter((item) => {
        const title = String(item.comic.title || "").toLowerCase();
        const issue = String(item.comic.issueNumber || "").toLowerCase();
        const publisher = String(item.comic.publisher || "").toLowerCase();
        const year = String(item.comic.year || "").toLowerCase();
        return title.includes(q) || issue.includes(q) || publisher.includes(q) || year.includes(q);
      });
    }

    if (publisherFilter !== "all") {
      result = result.filter(
        (item) => normalizePublisherDisplayName(item.comic?.publisher) === publisherFilter
      );
    }

    if ((tab === "owned" || tab === "for_sale") && boxFilter !== "all") {
      result = result.filter((item) => boxFilter === "none" ? !item.box_id : item.box_id === boxFilter);
    }

    if (decadeFilter !== "all") {
      result = result.filter((item) => inDecade(item.comic?.year, decadeFilter));
    }

    if (tab !== "wishlist" && gradeFilter !== "all") {
      result = result.filter((item) => gradeKind(gradeData[item.id] ?? item) === gradeFilter);
    }

    if (tab === "for_sale" && completionFilter !== "all") {
      const needed = new Set((completionFilter === "photo" ? completeness.needsPhoto : completionFilter === "shipping" ? completeness.needsShipping : completeness.needsPrice).map((item) => item.id));
      result = result.filter((item) => needed.has(item.id));
    }

    result.sort((a, b) => {
      // A leading "The" is ignored, as on a shop's racks and the A to Z bar.
      const titleA = titleSortKey(a.comic.title);
      const titleB = titleSortKey(b.comic.title);
      const yearA = Number(a.comic.year || 0);
      const yearB = Number(b.comic.year || 0);
      const issueA = String(a.comic.issueNumber || "");
      const issueB = String(b.comic.issueNumber || "");
      const valueA = Number(gradeData[a.id]?.market_value ?? a.market_value ?? marketValues[a.id]?.value) || 0;
      const valueB = Number(gradeData[b.id]?.market_value ?? b.market_value ?? marketValues[b.id]?.value) || 0;
      const addedA = Date.parse(a.created_at) || 0;
      const addedB = Date.parse(b.created_at) || 0;

      // Ties fall back to title, then issue number in run order (#2 before
      // #10), then copy. Without them a run listed as #11, #9, #2, #12.
      const byTitle = titleA.localeCompare(titleB);
      const byIssue = issueA.localeCompare(issueB, undefined, { numeric: true });
      const byCopy = Number(a.copy_number ?? 1) - Number(b.copy_number ?? 1);
      switch (sortBy) {
        case "title-asc":   return byTitle || byIssue || byCopy;
        case "title-desc":  return -byTitle || byIssue || byCopy;
        case "value-desc":  return valueB - valueA || byTitle || byIssue || byCopy;
        case "year-desc":   return yearB - yearA || byTitle || byIssue || byCopy;
        case "year-asc":    return yearA - yearB || byTitle || byIssue || byCopy;
        case "added-desc":  return addedB - addedA || byTitle || byIssue || byCopy;
        case "issue-asc":   return byIssue || byTitle || byCopy;
        case "issue-desc":  return -byIssue || byTitle || byCopy;
        default:            return 0;
      }
    });

    return result;
  }, [libraryItems, search, publisherFilter, boxFilter, decadeFilter, gradeFilter, gradeData, marketValues, sortBy, tab, completionFilter, completeness, justAddedIds]);

  const seriesGroups = useMemo(() => {
    const groups = groupLibraryRows(filteredItems).map((group) => {
      const years = [...group.years].filter(Number.isFinite).sort((a, b) => a - b);
      const numeric = [...group.items].sort((a, b) => String(a.comic?.issueNumber || "").localeCompare(String(b.comic?.issueNumber || ""), undefined, { numeric: true }));
      const catalogCover = numeric.find((item) => item.comic?.cover)?.comic?.cover || null;
      const photo = numeric.find((item) => gradeData[item.id]?.user_cover_url || item.user_cover_url);
      return {
        ...group,
        year: years.length === 0 ? "" : years.length === 1 ? years[0] : `${years[0]}-${years[years.length - 1]}`,
        cover: catalogCover || (photo ? resolveUserCover(gradeData[photo.id]?.user_cover_url || photo.user_cover_url) : null),
      };
    });
    return orderLibraryGroups(groups, sortBy, (item) => Number(gradeData[item.id]?.market_value ?? item.market_value ?? marketValues[item.id]?.value) || 0);
  }, [filteredItems, gradeData, marketValues, sortBy]);

  useEffect(() => {
    if (!shelfGridRef.current || typeof ResizeObserver === "undefined") return undefined;
    // Read the column count the browser actually laid out, so the open
    // series panel always lands after the last tile of its row.
    const observer = new ResizeObserver(() => {
      const grid = shelfGridRef.current;
      if (!grid) return;
      const columns = window.getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length;
      setShelfColumns(Math.max(1, columns));
    });
    observer.observe(shelfGridRef.current);
    return () => observer.disconnect();
  }, [viewMode, page, filteredItems.length]);

  const isSeriesView = viewMode === "shelf" || viewMode === "rows";
  // A to Z points at series in the shelf and at books in list or grid.
  const rowGroupOrder = useMemo(() => {
    if (!isSeriesView) return [];
    const dir = sortBy === "title-desc" ? -1 : 1;
    return seriesGroups
      .map((g) => ({ key: g.key, title: g.title }))
      .sort((a, b) => dir * titleSortKey(a.title).localeCompare(titleSortKey(b.title)));
  }, [isSeriesView, seriesGroups, sortBy]);
  const jumpEntries = useMemo(
    () => isSeriesView
      ? rowGroupOrder
      : filteredItems.map((item) => ({ key: item.id, title: item.comic?.title })),
    [isSeriesView, rowGroupOrder, filteredItems]
  );
  const letterStarts = useMemo(() => firstIndexByLetter(jumpEntries.map((e) => e.title)), [jumpEntries]);
  // key (book id or series key) -> its letter, for the first entry of each letter.
  const jumpAnchors = useMemo(() => {
    const out = new Map();
    for (const [letter, index] of letterStarts) out.set(jumpEntries[index].key, letter);
    return out;
  }, [letterStarts, jumpEntries]);
  const showAlphaBar = sortBy.startsWith("title") && filteredItems.length > 0 && !(tab === "for_sale" && (completionFilter === "price" || completionFilter === "shipping"));
  const [jumpTarget, setJumpTarget] = useState(null);
  const [currentLetter, setCurrentLetter] = useState(null);
  function jumpToLetter(letter) {
    const index = letterStarts.get(letter);
    if (index == null) return;
    const size = isSeriesView ? LIBRARY_SHELF_PAGE_SIZE : LIBRARY_PAGE_SIZE;
    setPage(Math.floor(index / size) + 1);
    setJumpTarget({ letter, at: Date.now() });
  }
  useEffect(() => {
    if (!jumpTarget) return;
    const el = document.querySelector(`[data-jump="${jumpTarget.letter}"]`);
    if (!el) return;
    const header = document.querySelector(".site-header")?.getBoundingClientRect().height || 0;
    window.scrollTo({ top: Math.max(0, window.scrollY + el.getBoundingClientRect().top - header - 12), behavior: "smooth" });
  }, [jumpTarget, page]);
  useEffect(() => {
    if (!showAlphaBar) return undefined;
    let frame = 0;
    const update = () => {
      frame = 0;
      const header = document.querySelector(".site-header")?.getBoundingClientRect().height || 0;
      const anchors = [...document.querySelectorAll("[data-jump]")];
      const visible = anchors.filter((element) => element.getBoundingClientRect().top >= header - 4)[0] || anchors[anchors.length - 1];
      if (visible?.dataset.jump) setCurrentLetter(visible.dataset.jump);
    };
    const onScroll = () => { if (!frame) frame = window.requestAnimationFrame(update); };
    window.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => { window.removeEventListener("scroll", onScroll); if (frame) window.cancelAnimationFrame(frame); };
  }, [showAlphaBar, page, viewMode, filteredItems.length]);

  const shelfPageGroups = seriesGroups.slice((page - 1) * LIBRARY_SHELF_PAGE_SIZE, page * LIBRARY_SHELF_PAGE_SIZE);
  // "Pick all here": the books on the page the member is looking at.
  const pageItemIds = (viewMode === "shelf" || viewMode === "rows"
    ? shelfPageGroups.flatMap((group) => group.items)
    : filteredItems.slice((page - 1) * LIBRARY_PAGE_SIZE, page * LIBRARY_PAGE_SIZE)
  ).map((item) => String(item.id));
  const canSelect = !isPublicPreview && filteredItems.length > 0;
  const openGroup = seriesGroups.find((group) => group.key === openSeries) || null;
  // Look-alike series ("The Amazing Spider-Man: ...") show only what tells them apart.
  const shortTitles = useMemo(() => shortSeriesTitles(seriesGroups.map((group) => group.title)), [seriesGroups]);
  // The open series' full run, for the issues not owned yet: the cached
  // /api/series/<id>/run the issue page's run strip reads (CDN-cached, no
  // database read per view). Collection tab only, never in public preview.
  const [runsBySeries, setRunsBySeries] = useState({});
  const [wantState, setWantState] = useState({});
  const openRunId = viewMode === "shelf" && tab === "owned" && !isPublicPreview && openGroup && openGroup.items.length > 1 ? openGroup.seriesId : null;
  useEffect(() => {
    if (!openRunId || runsBySeries[openRunId] !== undefined) return undefined;
    let cancelled = false;
    fetch(`/api/series/${encodeURIComponent(openRunId)}/run`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (!cancelled) setRunsBySeries((current) => ({ ...current, [openRunId]: Array.isArray(data?.issues) ? data.issues : null })); })
      .catch(() => { if (!cancelled) setRunsBySeries((current) => ({ ...current, [openRunId]: null })); });
    return () => { cancelled = true; };
  }, [openRunId, runsBySeries]);
  // Books in the open series that a filter is hiding still count as owned.
  const openSeriesOwned = useMemo(() => {
    if (!openRunId || !openGroup) return [];
    return libraryItems.filter((item) => item.comic?.seriesId === openRunId || (openGroup.seriesGcdId != null && item.comic?.seriesGcdId === openGroup.seriesGcdId));
  }, [openRunId, openGroup, libraryItems]);
  async function wantMissing(issueId) {
    setWantState((current) => ({ ...current, [issueId]: "saving" }));
    const result = await addToCollection(issueId, "wishlist").catch(() => ({ ok: false }));
    setWantState((current) => ({ ...current, [issueId]: result?.ok === false ? "error" : "done" }));
  }
  const detailItems = useMemo(() => {
    if (detailSourceItems.length) return detailSourceItems;
    if (openGroup) return [...openGroup.items].sort((a, b) => String(a.comic?.issueNumber || "").localeCompare(String(b.comic?.issueNumber || ""), undefined, { numeric: true }));
    if (viewMode === "grid") return filteredItems.slice((page - 1) * LIBRARY_PAGE_SIZE, page * LIBRARY_PAGE_SIZE);
    return [];
  }, [detailSourceItems, openGroup, viewMode, filteredItems, page]);
  const detailItem = detailItems.find((item) => item.id === detailItemId) || null;
  function openShelfGroup(group) {
    if (group.items.length === 1) {
      setDetailSourceItems(group.items);
      setDetailItemId(group.items[0].id);
      setOpenSeries("");
      return;
    }
    setDetailItemId(null);
    setDetailSourceItems([]);
    setOpenSeries((current) => current === group.key ? "" : group.key);
  }
  function closeDetails() { setDetailItemId(null); setDetailSourceItems([]); }
  function stepDetails(offset) {
    const index = detailItems.findIndex((item) => item.id === detailItemId);
    const next = detailItems[index + offset];
    if (next) setDetailItemId(next.id);
  }

  // Land back on page 1 whenever the underlying result set changes -
  // otherwise switching tabs (or typing a new search) can strand you on a
  // page number that no longer exists for the new filtered set. Only on a
  // real change: on mount the page came from the URL and must stay (Back
  // from an issue page). A view-mode switch resets in updateViewMode, since
  // the saved view mode loads after mount.
  const viewKey = `${tab}\u0000${search}\u0000${publisherFilter}\u0000${boxFilter}\u0000${decadeFilter}\u0000${gradeFilter}\u0000${sortBy}`;
  const lastViewKey = useRef(viewKey);
  useEffect(() => {
    if (lastViewKey.current === viewKey) return;
    lastViewKey.current = viewKey;
    setPage(1);
  }, [viewKey]);

  // Mirror the view into the address bar (replace, not push: sorting isn't a
  // page you'd want Back to step through).
  useEffect(() => {
    const next = libraryViewSearch(window.location.search, { tab, sort: sortBy, q: search, pub: publisherFilter, box: boxFilter, dec: decadeFilter, grade: gradeFilter, page, open: openSeries });
    if (next === window.location.search) return;
    window.history.replaceState(null, "", `${window.location.pathname}${next}${window.location.hash}`);
  }, [tab, sortBy, search, publisherFilter, boxFilter, decadeFilter, gradeFilter, page, openSeries]);

  // Remember how far down the list you were when you follow a link out, and
  // put you back there when you come back to the same view.
  useEffect(() => {
    function onClick(event) {
      const link = event.target?.closest?.("a[href]");
      if (!link || link.target === "_blank") return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === "/library") return;
      // A row links the same book from its cover, title and View button;
      // remember which one was tapped.
      const href = link.getAttribute("href") || "";
      const same = [...document.querySelectorAll("main a[href]")].filter((a) => a.getAttribute("href") === href);
      const anchor = { href, top: link.getBoundingClientRect().top, nth: Math.max(0, same.indexOf(link)) };
      try {
        window.sessionStorage.setItem(SCROLL_KEY, JSON.stringify(scrollMemory(window.location.search, window.scrollY, Date.now(), anchor)));
      } catch {
        // Storage blocked (private mode) or full: Back just won't restore the scroll spot.
      }
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  // undefined = not read yet; null = nothing to restore (or done).
  const pendingRestore = useRef(undefined);
  const listReady = !loading && filteredItems.length > 0;
  useEffect(() => {
    if (!listReady) return undefined;
    if (pendingRestore.current === undefined) {
      let saved = null;
      try {
        saved = JSON.parse(window.sessionStorage.getItem(SCROLL_KEY) || "null");
        window.sessionStorage.removeItem(SCROLL_KEY);
      } catch {
        // Unreadable or junk memory: nothing to restore, same as a first visit.
      }
      pendingRestore.current = scrollToRestore(saved, window.location.search);
    }
    const target = pendingRestore.current;
    if (!target) return undefined;
    // Covers, the value chart and stats fill in after the list does (some
    // seconds later on a desktop), which moves the list. Keep putting the
    // tapped book back in its spot for 6 s, and stop for good the moment the
    // member scrolls on their own. If this effect is torn down early (a
    // background refresh flips listReady), the next run picks it back up.
    let tries = 0;
    const finish = () => {
      pendingRestore.current = null;
      cleanup();
    };
    window.addEventListener("wheel", finish, { passive: true });
    window.addEventListener("touchstart", finish, { passive: true });
    window.addEventListener("keydown", finish);
    const timer = window.setInterval(() => {
      tries += 1;
      if (tries > 60) {
        finish();
        return;
      }
      const link = target.anchor
        ? [...document.querySelectorAll("main a[href]")].filter((a) => a.getAttribute("href") === target.anchor.href)[target.anchor.nth || 0] ?? null
        : null;
      const wanted = link
        ? Math.max(0, Math.round(window.scrollY + link.getBoundingClientRect().top - target.anchor.top))
        : target.y;
      if (!link && document.documentElement.scrollHeight < wanted + window.innerHeight * 0.5) return;
      if (Math.abs(window.scrollY - wanted) > 2) window.scrollTo(0, wanted);
    }, 100);
    function cleanup() {
      window.clearInterval(timer);
      window.removeEventListener("wheel", finish);
      window.removeEventListener("touchstart", finish);
      window.removeEventListener("keydown", finish);
    }
    return cleanup;
  }, [listReady]);

  const isHydrating = useMemo(() => {
    if (collections.length === 0) return false;
    return collections.some((item) => {
      const key = makeLibraryKey(item);
      return key && !comicIndex[key];
    });
  }, [collections, comicIndex]);

  const stats = useMemo(() => {
    const rawCurrent = collections.filter((item) => inTab(item, tab));
    const hydratedCurrent = rawCurrent
      .map((item) => ({ ...item, comic: comicIndex[makeLibraryKey(item)] || null }))
      .filter((item) => item.comic);

    const ownedCount = collections.filter((c) => c.status === "owned" || c.status === "for_sale").length;
    const wishlistCount = collections.filter((c) => c.status === "wishlist").length;
    const forSaleCount = collections.filter((c) => c.status === "for_sale").length;
    const unlinkedForSaleCount = collections.filter(isUnlinkedForSale).length;

    const uniqueSeries = new Set(
      hydratedCurrent.map(
        (item) => `${item.comic?.title || "Untitled"}::${normalizePublisherDisplayName(item.comic?.publisher)}`
      )
    ).size;

    const uniquePublishers = new Set(
      hydratedCurrent.map((item) => normalizePublisherDisplayName(item.comic?.publisher))
    ).size;

    const withYear = hydratedCurrent.filter((item) => item.comic.year);
    const newestYear = withYear.length
      ? Math.max(...withYear.map((item) => Number(item.comic.year)))
      : "-";

    // Phase 1 unify: bring Slabbed + Collection Value stats from the public
    // profile onto /library so the owner's management view matches what
    // visitors see. Slabbed = count of owned rows with a slab_company set.
    // Collection Value = sum of (market_value OR auto_market_value) across
    // owned rows, for-sale ones included (you still own them until they sell).
    // Wantlist is excluded because the user hasn't bought those yet.
    const ownedItems = collections.filter((c) => c.status === "owned" || c.status === "for_sale");
    const slabbedCount = ownedItems.filter((c) => c.slab_company).length;
    const slabRatio = ownedItems.length > 0
      ? Math.round((slabbedCount / ownedItems.length) * 100)
      : 0;

    let collectionValue = 0;
    for (const item of ownedItems) {
      const userValue = Number(item.market_value);
      if (!Number.isNaN(userValue) && userValue > 0) {
        collectionValue += userValue;
        continue;
      }
      // auto_market_value comes via marketValues[item.id] (already keyed by
      // collection.id from /api/library-hydrate). Fall through to that.
      const auto = marketValues?.[item.id]?.value;
      if (auto != null && !Number.isNaN(Number(auto))) {
        collectionValue += Number(auto);
      }
    }

    return {
      totalInView: rawCurrent.length,
      renderedInView: hydratedCurrent.length,
      ownedCount,
      wishlistCount,
      forSaleCount,
      unlinkedForSaleCount,
      uniqueSeries,
      uniquePublishers,
      newestYear,
      slabbedCount,
      slabRatio,
      collectionValue,
    };
  }, [collections, comicIndex, tab, marketValues]);

  const mobileStats = useMemo(
    () => getCollectionStats(allHydrated, marketValues),
    [allHydrated, marketValues]
  );

  // Hybrid-duplicate detection.
  //
  // Multiple GCD rows can be intentional physical copies. A hybrid duplicate
  // is the case this panel handles: the same
  // logical issue stored once as a local `comics` row and again as a
  // `gcd_issue_id` row after a later catalog match. Two different library keys,
  // same physical book.
  //
  // We group owned rows by normalized (title, issue_number) - sourced from
  // the hydrated `comic` object, since the raw library row doesn't carry
  // human-readable metadata. Rows whose comic hasn't hydrated yet are skipped
  // (they'll re-evaluate once hydration lands). A group counts as a dupe only
  // when at least one local AND one gcd row coexist - pure same-source pairs
  // would mean our dedup broke, which we want to know about separately and
  // is not what this panel is for.
  const duplicates = useMemo(() => {
    function normalizeDuplicateTitle(s) {
      return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
    }
    function normIssue(s) {
      return String(s || "").trim().toLowerCase();
    }
    const groups = new Map();
    for (const item of collections) {
      if (!isOwnedStatus(item.status)) continue;
      const key = makeLibraryKey(item);
      if (!key) continue;
      const comic = comicIndex[key];
      if (!comic) continue; // skip until hydrated
      const t = normalizeDuplicateTitle(comic.title);
      const n = normIssue(comic.issue_number);
      if (!t || !n) continue;
      const gkey = `${t}::${n}`;
      if (!groups.has(gkey)) groups.set(gkey, []);
      groups.get(gkey).push({ item, comic, libraryKey: key });
    }
    const dupeGroups = [];
    for (const [gkey, rows] of groups.entries()) {
      if (rows.length < 2) continue;
      const localCount = rows.filter((r) => r.item.gcd_issue_id == null).length;
      const gcdCount = rows.filter((r) => r.item.gcd_issue_id != null).length;
      // Only surface true hybrids - mixed sources. Two pure-local or two
      // pure-gcd rows would indicate a dedup bug; we don't pitch those as
      // "library health" because the cleanup path is different.
      if (localCount === 0 || gcdCount === 0) continue;
      const sample = rows[0];
      dupeGroups.push({
        key: gkey,
        count: rows.length,
        rows,
        title: sample.comic.title,
        issue: sample.comic.issue_number,
        localCount,
        gcdCount,
      });
    }
    dupeGroups.sort((a, b) => b.count - a.count);
    return dupeGroups;
  }, [collections, comicIndex]);

  const dupeTotal = duplicates.reduce((sum, g) => sum + (g.count - 1), 0);

  // Logged-out visitors get bounced to /login. This is the account owner's
  // collection-management view (CSV import/export, grade editing, catalog
  // linking) - not a public page (that's /u/[username]'s "public preview").
  // Without this guard, an anonymous visitor sees a fully-rendered "My
  // Library" shell (0 items, CSV upload buttons, Manage toggle) with no
  // indication they need to log in, and every mutating action silently
  // no-ops via its own internal `if (!user) return;` guard. Wait for
  // AuthContext to finish hydrating first so a logged-in user's hard
  // refresh doesn't flash /login (same pattern as /account).
  useEffect(() => {
    if (!authLoading && !user) router.replace("/login?next=/library");
  }, [authLoading, user, router]);

  if (authLoading || !user) {
    return (
      <main className="library-shell">
        <p style={{ opacity: 0.7, padding: 24 }}>Loading…</p>
      </main>
    );
  }

  return (
    <main className="library-shell">
      {upgradeBanner === "success" && (
        <div className="library-upgrade-banner success" role="status">
          <span className="library-upgrade-banner-icon" aria-hidden="true">✓</span>
          <div className="library-upgrade-banner-body">
            <strong>Welcome to Collector+.</strong> Thanks for supporting ComixCatalog.
          </div>
          <button
            type="button"
            className="library-upgrade-banner-close"
            onClick={() => setUpgradeBanner(null)}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}
      {upgradeBanner === "cancelled" && (
        <div className="library-upgrade-banner cancelled" role="status">
          <div className="library-upgrade-banner-body">
            Checkout cancelled. No charge.
            {MEMBERSHIP_SALES_OPEN && <> <Link href="/upgrade">Try again</Link> when you&rsquo;re ready.</>}
          </div>
          <button
            type="button"
            className="library-upgrade-banner-close"
            onClick={() => setUpgradeBanner(null)}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}
      {loadError && (
        <div className="library-upgrade-banner cancelled" role="alert">
          <div className="library-upgrade-banner-body">
            Couldn&rsquo;t load your library: {loadError}.{" "}
            <button
              type="button"
              className="auth-link-button"
              onClick={() => refreshLibrary?.()}
            >
              Retry
            </button>
          </div>
        </div>
      )}
      {/* View-mode toggle - owner round-trips between Manage and Public
          preview. Public preview = exactly what visitors see at /u/<name>,
          but rendered on the same data without losing scroll position. */}
      <div
        style={{
          display: "flex",
          justifyContent: "flex-end",
          marginBottom: 12,
        }}
      >
        <div
          role="tablist"
          aria-label="View mode"
          style={{
            display: "inline-flex",
            background: "rgba(255,255,255,0.04)",
            border: "1px solid rgba(255,255,255,0.1)",
            borderRadius: 8,
            padding: 3,
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={previewMode === "manage"}
            onClick={() => setPreviewMode("manage")}
            style={{
              padding: "6px 12px",
              borderRadius: 6,
              border: "none",
              background: previewMode === "manage" ? "var(--cc-gold, #FFD700)" : "transparent",
              color: previewMode === "manage" ? "#0d1733" : "rgba(255,255,255,0.7)",
              fontWeight: 700,
              fontSize: "0.8rem",
              cursor: "pointer",
            }}
          >
            Manage
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={previewMode === "public"}
            onClick={() => setPreviewMode("public")}
            style={{
              padding: "6px 12px",
              borderRadius: 6,
              border: "none",
              background: previewMode === "public" ? "var(--cc-gold, #FFD700)" : "transparent",
              color: previewMode === "public" ? "#0d1733" : "rgba(255,255,255,0.7)",
              fontWeight: 700,
              fontSize: "0.8rem",
              cursor: "pointer",
            }}
            title="See your collection the way visitors do"
          >
            Public preview
          </button>
        </div>
      </div>

      {isPublicPreview && (
        <div
          style={{
            marginBottom: 14,
            padding: "10px 14px",
            borderRadius: 8,
            background: "rgba(33,150,243,0.08)",
            border: "1px solid rgba(33,150,243,0.25)",
            fontSize: "0.85rem",
            opacity: 0.9,
          }}
        >
          👁 You&rsquo;re in <strong>Public preview</strong>. This is how visitors see your
          collection at <code>/u/{profile?.username}</code> - management controls are hidden,
          stats respect your privacy toggles. Click <strong>Manage</strong> above to edit.
        </div>
      )}

      <LibraryMobileBar
        isPublicPreview={isPublicPreview}
        tab={tab}
        setTab={setTab}
        counts={{ owned: stats.ownedCount, wantlist: stats.wishlistCount, forSale: stats.forSaleCount, unlinkedForSale: stats.unlinkedForSaleCount }}
        stats={mobileStats}
        valueOpen={mobileValueOpen}
        setValueOpen={setMobileValueOpen}
        search={search}
        setSearch={setSearch}
        publisherFilter={publisherFilter}
        setPublisherFilter={setPublisherFilter}
        availablePublishers={availablePublishers}
        boxFilter={boxFilter}
        setBoxFilter={setBoxFilter}
        boxes={boxes}
        decades={availableDecades}
        decadeFilter={decadeFilter}
        setDecadeFilter={setDecadeFilter}
        gradeCounts={gradeCounts}
        gradeFilter={gradeFilter}
        setGradeFilter={setGradeFilter}
        sortBy={sortBy}
        setSortBy={setSortBy}
        filteredCount={filteredItems.length}
        viewMode={viewMode}
        updateViewMode={updateViewMode}
        handleShare={handleShare}
        shareCopied={shareCopied}
        ownerId={user.id}
        username={profile?.username}
        handleExportCsv={handleExportCsv}
        handleExportPdf={handleExportPdf}
        csvExporting={csvExporting}
        pdfExporting={pdfExporting}
        handleCatalogAudit={handleCatalogAudit}
        catalogAuditing={catalogAuditing}
        setAllForSale={setAllForSale}
        bulkSaleBusy={bulkSaleBusy}
        marketplaceAllowed={marketplaceAllowed || marketplaceAccessLoading}
      />

      <section className="library-page-header">
        <div>
          <div className="library-kicker">
            {isPublicPreview ? "Public Showcase" : "Collection Management"}
          </div>
          <h1 className="library-title">
            {isPublicPreview && profile?.display_name ? profile.display_name : "My Library"}
          </h1>
          <p className="library-subtitle">
            {isPublicPreview
              ? "What other collectors and visitors see when they visit your profile."
              : "Manage your collection, wantlist, and CSV imports from one place."}
          </p>
          {profile?.username && !isPublicPreview && (
            <button
              type="button"
              className={`library-share-btn ${shareCopied ? "library-share-btn--copied" : ""}`}
              onClick={handleShare}
            >
              {shareCopied ? "✓ Link copied!" : "↗ Share my collection"}
            </button>
          )}
          {profile?.username && !isPublicPreview && (
            <ShareCardButton
              ownerId={user?.id}
              username={profile.username}
              className="library-share-btn"
            />
          )}
        </div>
        <div className="library-header-actions">
          {user && !isPublicPreview && (
            <>
              <LibraryToolsMenu
                busyText={
                  pdfExporting ? (stats.ownedCount > 1000 ? "Making your PDF, big collections take a few minutes" : "Making your PDF...")
                    : csvExporting ? "Exporting CSV..."
                    : wantlistExporting ? "Exporting wantlist..."
                    : catalogAuditing ? "Checking the catalog..."
                    : bulkSaleBusy ? "Updating listings..."
                    : ""
                }
                groups={[
                  {
                    label: "Export",
                    items: [
                      { label: "Insurance PDF", onClick: handleExportPdf, busy: pdfExporting, title: "Your collection as an insurance PDF" },
                      { label: "Spreadsheet (CSV)", onClick: handleExportCsv, busy: csvExporting, title: "Your collection as a CSV" },
                      { label: "Wantlist to shop with", onClick: handleExportWantlist, busy: wantlistExporting, hidden: stats.wishlistCount === 0, title: "Printable shopping list for cons and shops" },
                    ],
                  },
                  {
                    label: "Add books",
                    items: [
                      { label: "Import from CLZ, League or a spreadsheet", href: "/switch" },
                      { label: "Link books to the catalog", busy: catalogAuditing, onClick: async () => { await handleCatalogAudit(); document.querySelector(".library-catalog-linking")?.scrollIntoView({ behavior: "smooth", block: "center" }); } },
                    ],
                  },
                  {
                    label: "Boxes",
                    items: [
                      { label: "Manage boxes", href: "/library/boxes", hidden: !boxes },
                      { label: "Print box labels", href: "/library/boxes/print", hidden: !boxes?.length },
                    ],
                  },
                  {
                    label: "Selling",
                    items: [
                      { label: "List everything for sale", onClick: () => setAllForSale(true), busy: bulkSaleBusy, hidden: !marketplaceAllowed || !(stats.ownedCount > stats.forSaleCount) },
                      { label: "Take everything off sale", onClick: () => setAllForSale(false), busy: bulkSaleBusy, hidden: stats.forSaleCount === 0 },
                    ],
                  },
                ]}
              />
              <Link href="/scan" className="library-primary-btn">
                Scan a cover
              </Link>
            </>
          )}
        </div>
      </section>

      {user && !isPublicPreview && <SellerToShip />}

      <section className="library-topbar">
        <div className="library-tabs">
          <button
            className={`library-tab ${tab === "owned" ? "active" : ""}`}
            onClick={() => setTab("owned")}
          >
            Collection {stats.ownedCount > 0 && <span className="library-tab-count">{stats.ownedCount}</span>}
          </button>
          <button
            className={`library-tab ${tab === "wishlist" ? "active" : ""}`}
            onClick={() => setTab("wishlist")}
          >
            Wantlist {stats.wishlistCount > 0 && <span className="library-tab-count">{stats.wishlistCount}</span>}
          </button>
          {(stats.forSaleCount > 0 || tab === "for_sale") && (
            <button
              className={`library-tab ${tab === "for_sale" ? "active" : ""}`}
              onClick={() => setTab("for_sale")}
            >
              For sale <span className="library-tab-count">{stats.forSaleCount}</span>
              {!isPublicPreview && stats.unlinkedForSaleCount > 0 && <span className="library-tab-unlisted">{stats.unlinkedForSaleCount} not listed (link to catalog)</span>}
            </button>
          )}
          {!isPublicPreview && <Link className="library-tab" href="/library/sold">Sold</Link>}
        </div>

      </section>

      {/* Unified stats strip (Phase 2 of library/profile unify). Same
          component used on /u/[username] so the two surfaces never drift
          on stat shape, label wording, or computation. Owner sees
          everything (no privacy clamping); the public profile applies
          profile.show_wantlist / show_for_sale / show_value. */}
      {/* Managing: one summary line (the approved mockup, Dec 22, 2026) so the
          filters and the books start near the top; the value chart opens from
          it. Phones have the same line in LibraryMobileBar. Public preview
          keeps the strip visitors see. */}
      {!isPublicPreview && (
        <div className="library-summary-line">
          <span>
            <strong>{mobileStats.owned.toLocaleString("en-US")}</strong> {mobileStats.owned === 1 ? "book" : "books"}
            {" · "}{mobileStats.uniqueSeries.toLocaleString("en-US")} series
            {" · "}{mobileStats.slabbed.toLocaleString("en-US")} slabbed
            {mobileStats.value > 0 && <>{" · "}<strong className="library-summary-value">${Math.round(mobileStats.value).toLocaleString("en-US")}</strong> <PriceChartingCredit /></>}
          </span>
          <button
            type="button"
            className="library-summary-chart-btn"
            aria-expanded={mobileValueOpen}
            onClick={() => setMobileValueOpen((open) => !open)}
          >
            {mobileValueOpen ? "Hide value chart" : "Value chart"}
          </button>
        </div>
      )}

      {isPublicPreview && <CollectionStatsStrip
        collection={allHydrated}
        autoMarketValues={marketValues}
        visibility={
          isPublicPreview
            ? {
                wantlist: profile?.show_wantlist !== false,
                for_sale: profile?.show_for_sale !== false,
                value: profile?.show_value !== false,
              }
            : {}
        }
      />}

      {user && !isPublicPreview && (
        <ValueHistoryChart
          userId={user.id}
          currentValue={stats.collectionValue > 0 ? stats.collectionValue : null}
          className={`library-value-history ${mobileValueOpen ? "is-open" : ""}`}
        />
      )}

      {editing && (
        <ListingEditor
          listing={editing.listing}
          title={editing.title}
          estValue={editing.estValue}
          onClose={() => setEditing(null)}
          onPhotoAdded={(collectionId) => {
            trackEvent("listing_photo_added");
            setPhotoCollectionIds((prev) => new Set(prev).add(collectionId));
          }}
          onSaved={(saved) => {
            setMyListings((prev) => {
              const row = Object.values(prev).find((l) => l.id === saved.id);
              return row ? { ...prev, [row.collection_id]: { ...row, ...saved } } : prev;
            });
            // The editor can set the copy's condition; keep the grade badge in step.
            if (saved.collection_id && "condition" in saved) {
              const item = libraryItems.find((entry) => entry.id === saved.collection_id);
              if (item) setGradeData((prev) => ({ ...prev, [item.id]: { ...(prev[item.id] ?? gradeFromItem(item)), condition: saved.condition } }));
            }
          }}
        />
      )}
      {saleToast && <div className="sale-toast" role="status">{saleToast}</div>}

      <CollectionReconcileReview
        enabled={!isPublicPreview && Boolean(user?.id)}
        onChanged={() => refreshLibrary({ background: true })}
      />

      {/* ── Catalog linking ─────────────────────────────────────────
          Local-only books (added by CSV import or the manual /library/add
          form before a GCD match existed) are invisible to arc completion,
          run tracking, and future automatic valuation. This panel scans
          for matches in our catalog and offers a one-click upgrade.
          Hidden in public preview - it's a management action. */}
      {!isPublicPreview && (
      <section
        className={`library-catalog-linking ${catalogAuditing || catalogAudit || catalogOpen ? "is-active" : ""}`}
        style={{
          margin: "0 0 18px",
          padding: "12px 16px",
          borderRadius: 10,
          background: "rgba(76,175,80,0.05)",
          border: "1px solid rgba(76,175,80,0.20)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <strong style={{ color: "#4CAF50" }}>🔗 Catalog linking:</strong>{" "}
            <span style={{ opacity: 0.85 }}>
              {catalogAudit
                ? `${catalogAudit.summary.confident} confident match${catalogAudit.summary.confident === 1 ? "" : "es"}, ${catalogAudit.summary.ambiguous} need manual review, ${catalogAudit.summary.no_match} not in catalog yet.`
                : "Find books in your collection that aren't yet linked to our catalog. Linking unlocks story arc badges, run completion, and future valuation."}
            </span>
          </div>
          <button
              type="button"
              className="library-secondary-btn"
              onClick={handleCatalogAudit}
              disabled={catalogAuditing || catalogApplying}
              style={{ flexShrink: 0 }}
            >
              {catalogAuditing ? "Scanning…" : catalogAudit ? "Re-scan" : "Scan my library"}
          </button>
        </div>

        {catalogAudit && (catalogAudit.summary.confident > 0 || catalogAudit.summary.ambiguous > 0) && (
          <div style={{ marginTop: 12 }}>
            {catalogAudit.summary.confident > 0 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  flexWrap: "wrap",
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: "rgba(76,175,80,0.10)",
                  border: "1px solid rgba(76,175,80,0.30)",
                  marginBottom: 10,
                }}
              >
                <div style={{ fontSize: "0.9rem" }}>
                  <strong>{catalogAudit.summary.confident} confident match{catalogAudit.summary.confident === 1 ? "" : "es"}</strong>
                  {" "}can be linked in one click.
                </div>
                <button
                  type="button"
                  onClick={handleApplyConfidentLinks}
                  disabled={catalogApplying}
                  style={{
                    padding: "8px 14px",
                    borderRadius: 8,
                    border: "1px solid rgba(76,175,80,0.4)",
                    background: "linear-gradient(90deg, #4CAF50, #2196F3)",
                    color: "#fff",
                    fontWeight: 700,
                    cursor: catalogApplying ? "not-allowed" : "pointer",
                    opacity: catalogApplying ? 0.7 : 1,
                    flexShrink: 0,
                  }}
                >
                  {catalogApplying ? "Linking…" : `Link all ${catalogAudit.summary.confident}`}
                </button>
              </div>
            )}

            {catalogResult && (
              <div
                style={{
                  fontSize: "0.85rem",
                  opacity: 0.85,
                  marginBottom: 10,
                }}
              >
                ✓ Linked {catalogResult.linked} book{catalogResult.linked === 1 ? "" : "s"} to the catalog.
                {catalogResult.skipped > 0 && ` (${catalogResult.skipped} skipped.)`}
              </div>
            )}

            <button
              type="button"
              className="library-secondary-btn"
              onClick={() => setCatalogOpen((v) => !v)}
              style={{ marginBottom: 4 }}
            >
              {catalogOpen ? "Hide details" : "Show details"}
            </button>

            {catalogOpen && (
              <div style={{ marginTop: 12 }}>
                {catalogAudit.summary.confident > 0 && (
                  <>
                    <div style={{ fontWeight: 700, fontSize: "0.85rem", opacity: 0.7, marginBottom: 6 }}>
                      Confident matches
                    </div>
                    <ul style={{ margin: "0 0 14px", padding: 0, listStyle: "none" }}>
                      {catalogAudit.entries
                        .filter((e) => e.status === "confident")
                        .map((e) => (
                          <li
                            key={e.collection_id}
                            style={{
                              padding: "6px 0",
                              borderTop: "1px solid rgba(255,255,255,0.06)",
                              display: "flex",
                              justifyContent: "space-between",
                              gap: 12,
                              fontSize: "0.85rem",
                            }}
                          >
                            <div>
                              {e.comic?.series_title} #{e.comic?.issue_number}
                              {e.comic?.release_year ? ` (${e.comic.release_year})` : ""}
                            </div>
                            <div style={{ opacity: 0.65, fontSize: "0.8rem" }}>
                              → {e.candidate?.series_title} #{e.candidate?.issue_number}
                            </div>
                          </li>
                        ))}
                    </ul>
                  </>
                )}

                {catalogAudit.summary.ambiguous > 0 && (
                  <>
                    <div style={{ fontWeight: 700, fontSize: "0.85rem", opacity: 0.7, marginBottom: 6 }}>
                      Ambiguous - multiple catalog candidates
                    </div>
                    <ul style={{ margin: "0 0 14px", padding: 0, listStyle: "none" }}>
                      {catalogAudit.entries
                        .filter((e) => e.status === "ambiguous")
                        .map((e) => (
                          <li
                            key={e.collection_id}
                            style={{
                              padding: "8px 0",
                              borderTop: "1px solid rgba(255,255,255,0.06)",
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 12,
                              flexWrap: "wrap",
                              fontSize: "0.85rem",
                            }}
                          >
                            <div style={{ flex: "1 1 auto", minWidth: 0 }}>
                              <div style={{ fontWeight: 600 }}>
                                {e.comic?.series_title} #{e.comic?.issue_number}
                                {e.comic?.release_year ? ` (${e.comic.release_year})` : ""}
                              </div>
                              <div style={{ opacity: 0.6, fontSize: "0.8rem" }}>
                                {e.candidates?.length} possible match{e.candidates?.length === 1 ? "" : "es"}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="library-secondary-btn"
                              onClick={() => setPickerEntry(e)}
                              style={{ flexShrink: 0 }}
                            >
                              Choose match…
                            </button>
                          </li>
                        ))}
                    </ul>
                  </>
                )}

                {catalogAudit.summary.no_match > 0 && (
                  <>
                    <div style={{ fontWeight: 700, fontSize: "0.85rem", opacity: 0.7, marginBottom: 6 }}>
                      Not auto-matched - search the catalog manually
                    </div>
                    <ul style={{ margin: "0 0 6px", padding: 0, listStyle: "none" }}>
                      {catalogAudit.entries
                        .filter((e) => e.status === "no_match" && e.comic)
                        .map((e) => (
                          <li
                            key={e.collection_id}
                            style={{
                              padding: "8px 0",
                              borderTop: "1px solid rgba(255,255,255,0.06)",
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 12,
                              flexWrap: "wrap",
                              fontSize: "0.85rem",
                            }}
                          >
                            <div style={{ flex: "1 1 auto", minWidth: 0 }}>
                              <div style={{ fontWeight: 600 }}>
                                {e.comic?.series_title} #{e.comic?.issue_number}
                                {e.comic?.release_year ? ` (${e.comic.release_year})` : ""}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="library-secondary-btn"
                              onClick={() => setPickerEntry(e)}
                              style={{ flexShrink: 0 }}
                            >
                              Search…
                            </button>
                          </li>
                        ))}
                    </ul>
                    <div style={{ fontSize: "0.75rem", opacity: 0.55, marginTop: 6 }}>
                      Books that aren&rsquo;t in our catalog yet stay as local entries - they still appear in your collection, they just don&rsquo;t link to canonical art or arc badges until ingested.
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {catalogAudit && catalogAudit.summary.total === 0 && (
          <div style={{ marginTop: 8, fontSize: "0.85rem", opacity: 0.7 }}>
            ✓ All your owned books are already linked to the catalog. Nothing to do here.
          </div>
        )}
      </section>
      )}

      {/* ── Library health: hybrid duplicates ─────────────────────────────
          Surfaces when an issue is tracked once locally and once via GCD -
          a real data-hygiene problem caused by adding a book before our
          catalog had a match, then again after. Same-key dupes are blocked
          by the write path, so this is the only meaningful dupe class.
          Hidden in public preview - also a management action. */}
      {!isPublicPreview && duplicates.length > 0 && (
        <section
          style={{
            margin: "0 0 18px",
            padding: "12px 16px",
            borderRadius: 10,
            background: "rgba(255,193,7,0.06)",
            border: "1px solid rgba(255,193,7,0.25)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div>
              <strong style={{ color: "var(--cc-gold, #FFD700)" }}>
                ⚠ Library health:
              </strong>{" "}
              <span style={{ opacity: 0.85 }}>
                {duplicates.length} issue{duplicates.length === 1 ? "" : "s"}{" "}
                {duplicates.length === 1 ? "is" : "are"} tracked twice
                {" "}- once as a local entry and once linked to our catalog.
                {" "}Merging removes {dupeTotal} extra row{dupeTotal === 1 ? "" : "s"}.
              </span>
            </div>
            <button
                type="button"
                className="library-secondary-btn"
                onClick={() => setDupesOpen((v) => !v)}
                style={{ flexShrink: 0 }}
              >
                {dupesOpen ? "Hide details" : "Review"}
            </button>
          </div>
          {dupesOpen && (
            <ul style={{ margin: "12px 0 0", padding: 0, listStyle: "none" }}>
              {duplicates.map((g) => {
                // Prefer the GCD row as the "canonical" link target - it
                // carries cover art and our catalog metadata. Falls back to
                // any row's library key if GCD link is unavailable.
                const gcdRow = g.rows.find((r) => r.item.gcd_issue_id != null);
                const href = gcdRow
                  ? `/issue/gcd-${gcdRow.item.gcd_issue_id}`
                  : `/comic/${g.rows[0].item.comic_id}`;
                return (
                  <li
                    key={g.key}
                    style={{
                      padding: "8px 0",
                      borderTop: "1px solid rgba(255,255,255,0.06)",
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 12,
                      fontSize: "0.9rem",
                      alignItems: "center",
                    }}
                  >
                    <div>
                      <Link prefetch={false}
                        href={href}
                        style={{ color: "var(--cc-gold, #FFD700)", textDecoration: "none", fontWeight: 600 }}
                      >
                        {g.title} #{g.issue}
                      </Link>
                    </div>
                    <div style={{ opacity: 0.7, fontSize: "0.8rem", textAlign: "right" }}>
                      {g.localCount} local + {g.gcdCount} catalog
                    </div>
                  </li>
                );
              })}
              <li style={{ paddingTop: 10, opacity: 0.6, fontSize: "0.8rem" }}>
                Auto-merge is coming. For now, open each issue and remove the older
                local entry - your catalog-linked row keeps the cover art and metadata.
              </li>
            </ul>
          )}
        </section>
      )}

      <section className="library-layout">
        <section className="library-results-panel">
          <LibraryFilterBar
            tab={tab}
            count={filteredItems.length}
            search={search}
            setSearch={setSearch}
            publishers={availablePublishers}
            publisherFilter={publisherFilter}
            setPublisherFilter={setPublisherFilter}
            boxes={boxes}
            noBoxCount={libraryItems.filter((item) => !item.box_id).length}
            boxFilter={boxFilter}
            setBoxFilter={setBoxFilter}
            decades={availableDecades}
            decadeFilter={decadeFilter}
            setDecadeFilter={setDecadeFilter}
            gradeCounts={gradeCounts}
            gradeFilter={gradeFilter}
            setGradeFilter={setGradeFilter}
            sortBy={sortBy}
            setSortBy={setSortBy}
            viewMode={viewMode}
            updateViewMode={updateViewMode}
          />

          {canSelect && (
            <div className="library-select-toggle-row">
              <button
                type="button"
                className={`library-select-toggle${selecting ? " is-on" : ""}`}
                aria-pressed={selecting}
                onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
              >
                {selecting ? "Done picking" : "Select books"}
              </button>
              {selecting && <span className="library-select-hint">{viewMode === "shelf" || viewMode === "rows" ? "Tap a series to pick all of it, or open it to pick single books." : "Tap books to pick them."}</span>}
            </div>
          )}

          {showAlphaBar && <LibraryAlphaBar available={letterStarts} onJump={jumpToLetter} current={currentLetter} />}

          {(tab === "owned" || tab === "for_sale") && boxes && boxFilter !== "all" && (() => {
            const selectedBox = boxes.find((box) => box.id === boxFilter);
            if (!selectedBox) return null;
            const totalValue = filteredItems.reduce((sum, item) => {
              const savedValue = Number(gradeData[item.id]?.market_value ?? item.market_value);
              const value = savedValue > 0 ? savedValue : Number(marketValues?.[item.id]?.value);
              return Number.isFinite(value) && value > 0 ? sum + value : sum;
            }, 0);
            return <div className="box-library-header"><div><h2>{boxTitle(selectedBox)}</h2><p>{[selectedBox.range_note, selectedBox.place].filter(Boolean).join(" · ") || ""}</p><span>{filteredItems.length} books{totalValue > 0 ? ` · $${totalValue.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ""}</span></div><div><Link className="box-button" href={`/library/boxes/print?ids=${selectedBox.id}`}>Print label</Link><Link className="box-button" href={`/library/boxes#box-${selectedBox.id}`}>Edit box</Link></div></div>;
          })()}

          {(tab === "owned" || tab === "for_sale") && boxes && (search.trim() || publisherFilter !== "all" || boxFilter === "none") && <div className="box-bulk-bar"><span>Move {filteredItems.length === 1 ? "this book" : `these ${filteredItems.length} books`} to</span>{boxes.length ? <><select value={bulkTarget} disabled={bulkMoving} onChange={(e) => setBulkTarget(e.target.value)}><option value="none">No box</option>{boxes.map((box) => <option key={box.id} value={box.id}>{boxTitle(box)}</option>)}</select><button className="box-button box-button-primary" type="button" disabled={bulkMoving || !filteredItems.length} onClick={moveFilteredBooks}>{bulkMoving ? "Moving..." : "Move"}</button></> : <Link className="box-button box-button-primary" href="/library/boxes?new=1">Make a box first</Link>}{bulkMessage && <span className="box-bulk-message">{bulkMessage}</span>}{bulkError && <span className="box-inline-error">{bulkError}</span>}</div>}

          {tab === "for_sale" && !isPublicPreview && <PayoutsPrompt />}

          {tab === "for_sale" && !isPublicPreview && (
            <PricesAndSales entries={saleEntries} onChanged={reloadMyListings} />
          )}

          {tab === "for_sale" && !isPublicPreview && (
            <div className="listing-completeness-head">
              <span>
                <b>{completeness.needsPrice.length}</b> of your listings {completeness.needsPrice.length === 1 ? "has" : "have"} no price
              </span>
              {completeness.needsShipping.length > 0 && <span><b>{completeness.needsShipping.length}</b> {completeness.needsShipping.length === 1 ? "has" : "have"} no shipping price</span>}
              <span><b>{completeness.needsPhoto.length}</b> need a photo</span>
              <button type="button" className={completionFilter === "price" ? "active" : ""} onClick={() => setCompletionFilter(completionFilter === "price" ? "all" : "price")}>Needs a price</button>
              {(completeness.needsShipping.length > 0 || completionFilter === "shipping") && <button type="button" className={completionFilter === "shipping" ? "active" : ""} onClick={() => setCompletionFilter(completionFilter === "shipping" ? "all" : "shipping")}>Needs shipping</button>}
              <button type="button" className={completionFilter === "photo" ? "active" : ""} onClick={() => setCompletionFilter(completionFilter === "photo" ? "all" : "photo")}>Needs a photo</button>
            </div>
          )}

          {saleNotice && (
            <div className="listing-sale-notice" role="status">
              <span>{saleNotice}</span>
              <Link href="/library?tab=for_sale&completion=price" onClick={() => { setTab("for_sale"); setCompletionFilter("price"); setSaleNotice(""); }}>Price these books</Link>
              <button type="button" aria-label="Dismiss" onClick={() => setSaleNotice("")}>×</button>
            </div>
          )}

          {!loading && tab === "for_sale" && (completionFilter === "price" || completionFilter === "shipping") && filteredItems.length > 0 && (
            <div className="listing-price-run">
              {filteredItems.map((item) => {
                const listing = myListings[item.id];
                return listing ? (
                  <article key={item.id} className="listing-price-run-card">
                    <div><strong>{item.comic.title}{issueNumberSuffix(item.comic.issueNumber)}</strong><small>{item.comic.publisher || "Unknown Publisher"}</small></div>
                    <ListingQuickPrice listing={listing} estimate={Number(item.market_value) > 0 ? Number(item.market_value) : marketValues?.[item.id]?.value ?? null} onSaved={(saved) => updateListing(item.id, saved)} />
                  </article>
                ) : null;
              })}
            </div>
          )}

          {loading && <div className="library-empty-state">Loading…</div>}

          {!loading && filteredItems.length === 0 && isHydrating && (
            <div className={viewMode === "grid" || viewMode === "shelf" ? "library-shelf-grid" : "library-list"}>
              {Array.from({ length: Math.min(stats.totalInView || 6, 12) }).map((_, i) => (
                <div
                  key={`skeleton-${i}`}
                  className={viewMode === "grid" || viewMode === "shelf" ? "library-series-tile library-skeleton-card" : "library-list-row library-skeleton-row"}
                  aria-hidden="true"
                />
              ))}
            </div>
          )}

          {!loading && filteredItems.length === 0 && !isHydrating && (
            (() => {
              // Different empty states depending on whether the user has *any*
              // items in this tab (true empty) or just no items matching the
              // current search/filter (filtered empty).
              const totalInTab = collections.filter((c) => c.status === tab).length;
              // First-run activation: if the user has zero items in their
              // *entire* collection (not just this tab), show the search-led
              // FirstRunLibrary screen instead of the generic empty state.
              // The Wantlist tab still gets its own message because a
              // wantlist-empty-but-owned-nonempty user is a different mental
              // state from "I just signed up".
              const totalInAnyTab = collections.length;
              if (totalInTab === 0) {
                if (tab === "owned" && totalInAnyTab === 0) {
                  return <FirstRunLibrary />;
                }
                return tab === "owned" ? (
                  <EmptyState
                    icon="📚"
                    title="No comics in your collection yet"
                    body="Search the database for any series or issue, then add it to your collection to start tracking grades, values, and variants."
                    ctaHref="/search"
                    ctaLabel="Browse the database"
                    secondary={{ href: "/scan", label: "Scan a cover" }}
                  />
                ) : (
                  <EmptyState
                    icon="🎯"
                    title="Your wantlist is empty"
                    body="Add issues you're hunting for. We'll surface them when sellers list matching copies, and your wantlist becomes a public link you can share."
                    ctaHref="/search"
                    ctaLabel="Find issues to track"
                  />
                );
              }
              // Filtered empty (search / publisher filter active)
              return (
                <EmptyState
                  icon="🔍"
                  title="No matches"
                  body={`Nothing in your ${tab === "owned" ? "collection" : "wishlist"} matches the current search or filter.`}
                />
              );
            })()
          )}

          {/* ── LIST VIEW ── */}
          {!loading && filteredItems.length > 0 && !(tab === "for_sale" && completionFilter === "price") && viewMode === "list" && (
            <div className="library-list">
              {filteredItems.slice((page - 1) * LIBRARY_PAGE_SIZE, page * LIBRARY_PAGE_SIZE).map((item) => {
                const comic = item.comic;

                // Merge live grade state with DB values
                const liveGrade = gradeData[item.id] ?? gradeFromItem(item);

                const displayCover =
                  resolveUserCover(liveGrade.user_cover_url) ||
                  comic.cover ||
                  "/fallback-cover.png";

                return (
                  <article
                    key={`${item.id}-${item.libraryKey}-${item.status}`}
                    className={`library-list-row${selecting ? " is-selecting" : ""}${picked.has(String(item.id)) ? " is-picked" : ""}`}
                    data-jump={viewMode === "list" ? jumpAnchors.get(item.id) : undefined}
                  >
                    {selecting && (
                      <label className="library-pick-box">
                        <input
                          type="checkbox"
                          checked={picked.has(String(item.id))}
                          onChange={() => setPicked((current) => toggleId(current, item.id))}
                        />
                        <span className="sr-only">Pick {comic.title}{issueNumberSuffix(comic.issueNumber)}</span>
                      </label>
                    )}
                    <Link prefetch={false} href={getLibraryHref(item, comic)} className="library-list-cover">
                      <img
                        src={coverThumb(displayCover)}
                        alt={comic.title}
                        loading="lazy"
                      />
                      {item.status === "for_sale" && (item.gcd_issue_id != null ? (
                        <span className="library-sale-tag">For sale</span>
                      ) : (
                        <span className="library-sale-tag is-unlisted" title="Link this book to a catalog issue to list it on the Marketplace">Not listed</span>
                      ))}
                      {USER_COVER_UPLOAD_ENABLED && liveGrade.user_cover_url && (
                        <span className="library-cover-tag" title="Your photo">Your photo</span>
                      )}
                    </Link>

                    <div className="library-list-main">
                      <Link prefetch={false} href={getLibraryHref(item, comic)} className="library-list-title">
                        {comic.title}
                        {issueNumberSuffix(comic.issueNumber)}
                        {item.variant_label ? (
                          <span style={{ opacity: 0.7, fontWeight: 500 }}> ({item.variant_label})</span>
                        ) : null}
                        {item.copy_number > 1 ? (
                          <span style={{ opacity: 0.55, fontWeight: 500, fontSize: "0.85em" }}> · Copy {item.copy_number}</span>
                        ) : null}
                      </Link>

                      <div className="library-list-meta">
                        <span>{comic.publisher || "Unknown Publisher"}</span>
                        <span>•</span>
                        <span>{comic.year || "Unknown Year"}</span>
                        <BoxChip item={item} boxes={boxes} />
                        <span>•</span>
                        <span>{tab === "owned" ? "In Collection" : "On Wantlist"}</span>
                        {item.status === "wishlist" && item.gcd_issue_id != null && forSaleByIssue[Number(item.gcd_issue_id)] && (
                          <>
                            <span>•</span>
                            <Link prefetch={false} href={`/issue/gcd-${item.gcd_issue_id}`} className="library-want-sale">
                              {forSaleByIssue[Number(item.gcd_issue_id)].label}
                            </Link>
                          </>
                        )}
                        {liveGrade.slab_company && (
                          <>
                            <span>•</span>
                            <span style={{ color: "var(--cc-gold)", fontWeight: 700 }}>
                              {liveGrade.slab_company}
                            </span>
                          </>
                        )}
                        {liveGrade.purchase_price != null && (
                          <>
                            <span>•</span>
                            <span title="What you paid">
                              Paid ${Number(liveGrade.purchase_price).toFixed(2)}
                            </span>
                          </>
                        )}
                        <LibraryValueBits liveGrade={liveGrade} mv={marketValues[item.id]} />
                      </div>

                      {(tab === "owned" || tab === "for_sale") && !isPublicPreview && <BoxMoveControl item={item} boxes={boxes} onMove={moveBook} />}

                      {!isPublicPreview && <UnlinkedForSaleNotice item={item} onLink={() => setPickerEntry({ collection_id: item.id, comic: { series_title: comic.title, issue_number: comic.issueNumber, release_year: comic.year } })} />}

                      {(tab === "owned" || tab === "for_sale") && !isPublicPreview && (item.status === "for_sale" || marketplaceAllowed || marketplaceAccessLoading) && (
                        <GradeEditor
                          collectionId={item.id}
                          initialData={liveGrade}
                          canonicalCover={comic.cover || null}
                          releaseYear={comic.year || null}
                          gcdIssueId={item.gcd_issue_id ?? null}
                          shareCover={Boolean(item.gcd_issue_id) && isBlankCover(comic.cover)}
                          onVersionChange={(changed) => { markIssueStale(changed?.gcd_issue_id); refreshLibrary({ background: true }); }}
                          onSave={(updated) => {
                            setGradeData((prev) => ({ ...prev, [item.id]: { ...liveGrade, ...updated } }));
                            // Refresh the library's own rows (and the browser copy) so a reload
                            // or the value lookup never works from the pre-save copy.
                            refreshLibrary({ background: true });
                          }}
                        />
                      )}
                    </div>

                    <div className="library-list-actions">
                      {(tab === "owned" || tab === "for_sale") && !isPublicPreview && item.status !== "for_sale" && !marketplaceAllowed && !marketplaceAccessLoading && (
                        <span className="library-select-note">Selling is open to approved members while the marketplace grows.</span>
                      )}
                      {(tab === "owned" || tab === "for_sale") && !isPublicPreview && (item.status === "for_sale" || marketplaceAllowed || marketplaceAccessLoading) && (
                        <button
                          className="library-row-btn"
                          onClick={() => toggleForSale(item)}
                          type="button"
                        >
                          {item.status === "for_sale" ? "Take off sale" : "Mark for sale"}
                        </button>
                      )}
                      {item.status === "for_sale" && !isPublicPreview && myListings[item.id] && (
                        <button
                          className="library-row-btn library-edit-listing"
                          type="button"
                          onClick={() =>
                            setEditing({
                              listing: myListings[item.id],
                              title: `${comic.title}${issueNumberSuffix(comic.issueNumber)}`,
                              estValue: Number(liveGrade?.market_value) > 0 ? Number(liveGrade.market_value) : marketValues?.[item.id]?.value ?? null,
                            })
                          }
                        >
                          {myListings[item.id].price_cents != null
                            ? `Listed at $${(myListings[item.id].price_cents / 100).toLocaleString("en-US")}`
                            : "Add a price"}
                        </button>
                      )}
                      {item.status === "for_sale" && !isPublicPreview && (
                        <MarkSoldButton collectionItemId={item.id} ownerId={user.id} onRecorded={saleRecorded} />
                      )}
                      {/* Unlink - only on GCD-linked rows, only in manage mode.
                          Undoes a bad catalog-link by removing the row so user
                          can re-add via search. */}
                      {!isPublicPreview && item.gcd_issue_id != null && (
                        <button
                          className="library-row-btn"
                          onClick={() => handleUnlinkRow(item)}
                          type="button"
                          title="Unlink this row from the catalog and remove it"
                          style={{ color: "rgba(255,200,150,0.85)" }}
                        >
                          Unlink
                        </button>
                      )}
                      <Link prefetch={false} href={getLibraryHref(item, comic)} className="library-row-btn primary">
                        View
                      </Link>
                    </div>
                    {completingId === item.id && myListings[item.id] && (
                      <ListingCompletionPanel listing={myListings[item.id]} estimate={Number(liveGrade?.market_value) > 0 ? Number(liveGrade.market_value) : marketValues?.[item.id]?.value ?? null} onSaved={(saved) => updateListing(item.id, saved)} onPhotoAdded={() => setPhotoCollectionIds((prev) => new Set(prev).add(item.id))} onClose={() => setCompletingId(null)} />
                    )}
                  </article>
                );
              })}
            </div>
          )}
          {!loading && filteredItems.length > 0 && !(tab === "for_sale" && completionFilter === "price") && viewMode === "list" && (
            <PaginationBar page={page} setPage={setPage} totalCount={filteredItems.length} pageSize={LIBRARY_PAGE_SIZE} />
          )}

          {/* ── ROWS VIEW (series-collapse) ──
              One row per (title, year) group with a thumb + issue summary.
              Click to expand and reveal the existing list-row rendering
              (with full GradeEditor for owned items). Best for collectors
              with dense runs across many series and for mobile density. */}
          {!loading && filteredItems.length > 0 && !(tab === "for_sale" && (completionFilter === "price" || completionFilter === "shipping")) && viewMode === "shelf" && (
            <>
              <div className="library-shelf-grid" ref={shelfGridRef}>
                {(() => {
                // The open series' panel goes after the last tile of the
                // open tile's row, whichever tile that is.
                const openIndex = shelfPageGroups.findIndex((group) => group.key === openSeries);
                const openRowEnd = openIndex >= 0 ? endOfRowIndex(openIndex, shelfColumns, shelfPageGroups.length) : -1;
                const openBooks = openIndex >= 0 ? [...shelfPageGroups[openIndex].items].sort((a, b) => String(a.comic?.issueNumber || "").localeCompare(String(b.comic?.issueNumber || ""), undefined, { numeric: true })) : [];
                return shelfPageGroups.map((group, index) => {
                  const open = index === openIndex;
                  const value = group.items.reduce((sum, item) => {
                    const amount = Number(gradeData[item.id]?.market_value ?? item.market_value ?? marketValues[item.id]?.value);
                    return amount > 0 ? sum + amount : sum;
                  }, 0);
                  return <Fragment key={group.key}>
                    {(() => {
                      // While picking, a series tile picks (or clears) its whole
                      // series; open the series to pick single books.
                      const pickState = selecting ? groupState(picked, group.items.map((item) => item.id)) : "none";
                      return <button type="button" className={`library-series-tile ${open ? "is-open" : ""}${pickState !== "none" ? " is-picked" : ""}`} data-jump={jumpAnchors.get(group.key)} onClick={() => { if (selecting) { setPicked((current) => toggleGroup(current, group.items.map((item) => item.id))); return; } openShelfGroup(group); }} aria-expanded={!selecting && group.items.length > 1 ? open : undefined} aria-pressed={selecting ? pickState === "all" : undefined}>
                      <span className="library-series-cover-wrap">{group.cover ? <img src={coverThumb(group.cover)} alt="" loading="lazy" /> : <span className="library-series-cover-empty" />}{group.items.length > 1 && <span className="library-series-count">{group.items.length}</span>}{open && <span className="library-series-caret" aria-hidden="true" />}{selecting && <span className={`library-pick-check${pickState === "all" ? " is-on" : pickState === "some" ? " is-some" : ""}`} aria-hidden="true">{pickState === "some" ? "–" : "✓"}</span>}</span>
                      <span className="library-series-title" title={shortTitles.has(group.title) ? group.title : undefined}>{shortTitles.get(group.title) || group.title}</span>
                      <span className="library-series-year">{group.year || "Year unknown"}</span>
                      <span className="library-series-ranges">{formatRanges(group.items) || `${group.items.length} item${group.items.length === 1 ? "" : "s"}`}</span>
                      {value > 0 && <span className="library-series-value">${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}</span>}
                    </button>;
                    })()}
                    {index === openRowEnd && (() => {
                      const run = !selecting && openRunId ? runsBySeries[openRunId] : null;
                      const gaps = run ? runWithGaps(run, openBooks, { alsoOwned: openSeriesOwned }) : null;
                      const entries = gaps ? gaps.entries : openBooks.map((item) => ({ kind: "owned", item }));
                      return <div className="library-shelf-expander">
                      {shortTitles.has(shelfPageGroups[openIndex]?.title) && <p className="library-shelf-expander-title">{shelfPageGroups[openIndex].title}</p>}
                      <div className="library-shelf-books">{entries.map((entry) => {
                      if (entry.kind === "missing") {
                        const issue = entry.issue;
                        const state = wishlistIds?.has(issue.id) ? "done" : wantState[issue.id];
                        return <div className="library-shelf-book is-missing" key={`missing-${issue.id}`}>
                          <Link className="library-shelf-book-cover" href={`/issue/${issue.id}`} aria-label={`#${issue.n}, not in your collection`}>{issue.cover ? <img src={issue.cover} alt="" loading="lazy" /> : <span className="library-missing-blank">#{issue.n}</span>}</Link>
                          <span className="library-shelf-book-issue">#{issue.n} · Missing</span>
                          {state === "done"
                            ? <span className="library-missing-wanted">On wantlist</span>
                            : <button type="button" className="library-missing-want" disabled={state === "saving"} onClick={() => wantMissing(issue.id)}>{state === "saving" ? "Adding…" : state === "error" ? "Try again" : "+ Want"}</button>}
                        </div>;
                      }
                      const item = entry.item;
                      const comic = item.comic;
                      const grade = gradeData[item.id] ?? gradeFromItem(item);
                      const cover = resolveUserCover(grade.user_cover_url) || comic.cover || "/fallback-cover.png";
                      const isPicked = picked.has(String(item.id));
                      return <button type="button" className={`library-shelf-book${isPicked ? " is-picked" : ""}`} key={item.id} aria-pressed={selecting ? isPicked : undefined} onClick={() => { if (selecting) { setPicked((current) => toggleId(current, item.id)); return; } setDetailItemId(item.id); }}><span className="library-shelf-book-cover"><img src={coverThumb(cover)} alt="" loading="lazy" />{selecting && <span className={`library-pick-check${isPicked ? " is-on" : ""}`} aria-hidden="true">✓</span>}{item.status === "for_sale" && <span className="library-sale-tag">For sale</span>}</span><span className="library-shelf-book-issue">{issueNumberSuffix(comic.issueNumber) || "Issue"}{item.variant_label ? ` · ${item.variant_label}` : ""}</span><GradeBadge grade={grade.grade_numeric} company={grade.slab_company} condition={grade.condition} /></button>;
                    })}</div>
                      {gaps && gaps.missingTotal > 0 && <p className="library-shelf-run-note">{gaps.missingTotal.toLocaleString("en-US")} missing from this run{gaps.missingHidden > 0 ? ` (${gaps.missingHidden.toLocaleString("en-US")} not shown here)` : ""}. <Link href={`/series/${encodeURIComponent(openRunId)}?show=missing`}>See them on the series page →</Link></p>}
                      </div>;
                    })()}
                  </Fragment>;
                });
                })()}
              </div>
              <PaginationBar page={page} setPage={setPage} totalCount={seriesGroups.length} pageSize={LIBRARY_SHELF_PAGE_SIZE} />
            </>
          )}

          {!loading && filteredItems.length > 0 && !(tab === "for_sale" && completionFilter === "price") && viewMode === "rows" && (() => {
            const groups = groupLibraryRows(filteredItems);
            for (const g of groups) {
              if (g.cover) continue;
              for (const item of g.items) {
                const liveGrade = gradeData[item.id];
                const userCover = USER_COVER_UPLOAD_ENABLED
                  ? resolveUserCover(liveGrade?.user_cover_url ?? item.user_cover_url)
                  : null;
                if (userCover) { g.cover = userCover; break; }
              }
            }
            const groupList = groups.map((g) => {
              const years = [...g.years].filter((y) => Number.isFinite(y)).sort((a, b) => a - b);
              g.year = years.length === 0 ? "" : years.length === 1 ? years[0] : `${years[0]}–${years[years.length - 1]}`;
              return g;
            }).sort((a, b) => (sortBy === "title-desc" ? -1 : 1) * titleSortKey(a.title).localeCompare(titleSortKey(b.title)));

            // Paginate by GROUP, not raw item count - a series' issues
            // shouldn't split across pages just because the running item
            // total crossed LIBRARY_PAGE_SIZE mid-group.
            const pagedGroupList = groupList.slice(
              (page - 1) * LIBRARY_ROWS_PAGE_SIZE,
              page * LIBRARY_ROWS_PAGE_SIZE
            );

            // Compress numeric issue#s into "#1, #3-7" style ranges.
            const formatRanges = (items) => {
              const nums = [], extras = [];
              for (const it of items) {
                const raw = String(it.comic?.issueNumber || "").trim();
                if (!raw) continue;
                const m = raw.match(/^-?\d+(\.\d+)?/);
                if (m) nums.push(Number(m[0]));
                else extras.push(raw);
              }
              nums.sort((a, b) => a - b);
              const ranges = [];
              let start = null, prev = null;
              for (const n of nums) {
                if (start === null) { start = n; prev = n; continue; }
                if (n === prev + 1) { prev = n; continue; }
                ranges.push(start === prev ? `#${start}` : `#${start}-${prev}`);
                start = n; prev = n;
              }
              if (start !== null) ranges.push(start === prev ? `#${start}` : `#${start}-${prev}`);
              return [...ranges, ...extras.map(s => `#${s}`)].join(", ");
            };

            return (
              <>
              <ul className="series-rows">
                {pagedGroupList.map((g) => {
                  const open = expandedSeries.has(g.key);
                  const summary = formatRanges(g.items)
                    || `${g.items.length} item${g.items.length === 1 ? "" : "s"}`;
                  const totalValue = g.items.reduce((sum, it) => {
                    const v = Number(gradeData[it.id]?.market_value ?? it.market_value);
                    return Number.isFinite(v) && v > 0 ? sum + v : sum;
                  }, 0);
                  return (
                    <li key={g.key} className={`series-row ${open ? "is-open" : ""}`} data-jump={jumpAnchors.get(g.key)}>
                      <button
                        type="button"
                        className="series-row-head"
                        onClick={() => toggleSeriesExpanded(g.key)}
                        aria-expanded={open}
                      >
                        <div className="series-row-thumb">
                          {g.cover ? (
                            <img src={coverThumb(g.cover)} alt="" loading="lazy" />
                          ) : (
                            <div className="series-row-thumb-empty" />
                          )}
                        </div>
                        <div className="series-row-body">
                          <div className="series-row-title">
                            {g.title}
                            {g.year ? <span className="series-row-year"> ({g.year})</span> : null}
                          </div>
                          <div className="series-row-meta">
                            <span className="series-row-count">
                              {g.items.length} issue{g.items.length === 1 ? "" : "s"}
                            </span>
                            <span className="series-row-dot">·</span>
                            <span className="series-row-summary">{summary}</span>
                            {totalValue > 0 && (
                              <>
                                <span className="series-row-dot">·</span>
                                <span className="series-row-value">${totalValue.toLocaleString()}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <span className="series-row-chevron" aria-hidden>
                          {open ? "▾" : "▸"}
                        </span>
                      </button>
                      {open && (
                        <div className="series-row-grid library-list">
                          {g.items.map((item) => {
                            const comic = item.comic;
                            const liveGrade = gradeData[item.id] ?? gradeFromItem(item);
                            const displayCover =
                              resolveUserCover(liveGrade.user_cover_url) ||
                              comic.cover ||
                              "/fallback-cover.png";
                            return (
                              <article
                                key={`${item.id}-${item.libraryKey}-${item.status}`}
                                className="library-list-row"
                              >
                                <Link prefetch={false} href={getLibraryHref(item, comic)} className="library-list-cover">
                                  <img src={coverThumb(displayCover)} alt={comic.title} loading="lazy" />
                                </Link>
                                <div className="library-list-main">
                                  <Link prefetch={false} href={getLibraryHref(item, comic)} className="library-list-title">
                                    {comic.title}
                                    {issueNumberSuffix(comic.issueNumber)}
                                    {item.variant_label ? (
                                      <span style={{ opacity: 0.7, fontWeight: 500 }}> ({item.variant_label})</span>
                                    ) : null}
                                    {item.copy_number > 1 ? (
                                      <span style={{ opacity: 0.55, fontWeight: 500, fontSize: "0.85em" }}> · Copy {item.copy_number}</span>
                                    ) : null}
                                  </Link>
                                  <div className="library-list-meta">
                                    <span>{comic.year || "Unknown Year"}</span>
                                    <BoxChip item={item} boxes={boxes} />
                                    {liveGrade.slab_company && (
                                      <>
                                        <span>•</span>
                                        <span>{liveGrade.slab_company} {Number(liveGrade.grade_numeric).toFixed(1)}</span>
                                      </>
                                    )}
                                    {liveGrade.market_value > 0 && (
                                      <>
                                        <span>•</span>
                                        <span style={{ color: "#4ade80" }}>${Number(liveGrade.market_value).toLocaleString()}</span>
                                      </>
                                    )}
                                  </div>
                                  {!isPublicPreview && <UnlinkedForSaleNotice item={item} onLink={() => setPickerEntry({ collection_id: item.id, comic: { series_title: comic.title, issue_number: comic.issueNumber, release_year: comic.year } })} />}
                                  {(tab === "owned" || tab === "for_sale") && !isPublicPreview && (
                                    <div style={{ marginTop: 6 }}>
                                      <GradeEditor
                                        collectionId={item.id}
                                        initialData={liveGrade}
                                        canonicalCover={comic.cover || null}
                                        releaseYear={comic.year || null}
                                        gcdIssueId={item.gcd_issue_id ?? null}
                                        shareCover={Boolean(item.gcd_issue_id) && isBlankCover(comic.cover)}
                                        onVersionChange={(changed) => { markIssueStale(changed?.gcd_issue_id); refreshLibrary({ background: true }); }}
                                        onSave={(updated) => {
                                          setGradeData((prev) => ({ ...prev, [item.id]: { ...liveGrade, ...updated } }));
                                          // Refresh the library's own rows (and the browser copy) so a reload
                                          // or the value lookup never works from the pre-save copy.
                                          refreshLibrary({ background: true });
                                        }}
                                      />
                                    </div>
                                  )}
                                  {(tab === "owned" || tab === "for_sale") && !isPublicPreview && <BoxMoveControl item={item} boxes={boxes} onMove={moveBook} />}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <PaginationBar page={page} setPage={setPage} totalCount={groupList.length} pageSize={LIBRARY_ROWS_PAGE_SIZE} />
              </>
            );
          })()}

          {/* ── GRID VIEW ── */}
          {!loading && filteredItems.length > 0 && !(tab === "for_sale" && completionFilter === "price") && viewMode === "grid" && (
            <div className="comic-grid library-grid">
              {filteredItems.slice((page - 1) * LIBRARY_PAGE_SIZE, page * LIBRARY_PAGE_SIZE).map((item) => {
                const comic = item.comic;
                const liveGrade = gradeData[item.id] ?? gradeFromItem(item);

                const displayCover =
                  resolveUserCover(liveGrade.user_cover_url) ||
                  comic.cover ||
                  "/fallback-cover.png";

                return (
                  <article
                    key={`${item.id}-${item.libraryKey}-${item.status}`}
                    className={`comic-card${selecting ? " is-selecting" : ""}${picked.has(String(item.id)) ? " is-picked" : ""}`}
                    data-jump={jumpAnchors.get(item.id)}
                  >
                    <Link prefetch={false} href={getLibraryHref(item, comic)} className="card-link" aria-pressed={selecting ? picked.has(String(item.id)) : undefined} onClick={(event) => { event.preventDefault(); if (selecting) { setPicked((current) => toggleId(current, item.id)); return; } setDetailSourceItems(filteredItems.slice((page - 1) * LIBRARY_PAGE_SIZE, page * LIBRARY_PAGE_SIZE)); setDetailItemId(item.id); }}>
                      <div className="comic-card-cover">
                        {selecting && <span className={`library-pick-check${picked.has(String(item.id)) ? " is-on" : ""}`} aria-hidden="true">✓</span>}
                        <img
                          src={coverThumb(displayCover)}
                          alt={comic.title}
                          loading="lazy"
                        />
                        {item.status === "for_sale" && (item.gcd_issue_id != null ? (
                        <span className="library-sale-tag">For sale</span>
                      ) : (
                        <span className="library-sale-tag is-unlisted" title="Link this book to a catalog issue to list it on the Marketplace">Not listed</span>
                      ))}
                        {USER_COVER_UPLOAD_ENABLED && liveGrade.user_cover_url && (
                          <span className="library-cover-tag" title="Your photo">Your photo</span>
                        )}
                      </div>
                      <div className="comic-card-title">
                        {comic.title}
                        {issueNumberSuffix(comic.issueNumber)}
                        {item.variant_label ? (
                          <span style={{ opacity: 0.7, fontWeight: 500 }}> ({item.variant_label})</span>
                        ) : null}
                      </div>
                      <div className="comic-card-meta">
                        <BoxChip item={item} boxes={boxes} />
                        {comic.publisher || "Unknown Publisher"} • {comic.year || "Unknown"}
                        {item.copy_number > 1 ? ` · Copy ${item.copy_number}` : ""}
                      </div>
                    </Link>

                    {!isPublicPreview && <UnlinkedForSaleNotice item={item} onLink={() => setPickerEntry({ collection_id: item.id, comic: { series_title: comic.title, issue_number: comic.issueNumber, release_year: comic.year } })} />}

                    {item.status === "for_sale" && !isPublicPreview && myListings[item.id]?.price_cents == null && (
                      <button
                        type="button"
                        className="library-add-price-chip"
                        onClick={() =>
                          setEditing({
                            listing: myListings[item.id],
                            title: `${comic.title}${issueNumberSuffix(comic.issueNumber)}`,
                            estValue: Number(liveGrade?.market_value) > 0 ? Number(liveGrade.market_value) : marketValues?.[item.id]?.value ?? null,
                          })
                        }
                      >
                        Add a price
                      </button>
                    )}

                    {(liveGrade.grade_numeric || liveGrade.condition) && (
                      <div style={{ padding: "4px 10px 0" }}>
                        <GradeBadge
                          grade={liveGrade.grade_numeric}
                          company={liveGrade.slab_company}
                          condition={liveGrade.condition}
                        />
                      </div>
                    )}

                    {completingId === item.id && myListings[item.id] && (
                      <ListingCompletionPanel listing={myListings[item.id]} estimate={Number(liveGrade?.market_value) > 0 ? Number(liveGrade.market_value) : marketValues?.[item.id]?.value ?? null} onSaved={(saved) => updateListing(item.id, saved)} onPhotoAdded={() => setPhotoCollectionIds((prev) => new Set(prev).add(item.id))} onClose={() => setCompletingId(null)} />
                    )}
                  </article>
                );
              })}
            </div>
          )}
          {!loading && filteredItems.length > 0 && !(tab === "for_sale" && completionFilter === "price") && viewMode === "grid" && (
            <PaginationBar page={page} setPage={setPage} totalCount={filteredItems.length} pageSize={LIBRARY_PAGE_SIZE} />
          )}
        </section>

        {/* Run progress, collectors to follow and collection insights sat in
            the left sidebar beside the filters until Dec 22, 2026; with the
            filters moved above the books they sit under them instead. */}
        <aside className="library-insights">
          <RunCompletionWidget />
          <SuggestedCollectors compact />
          <div className="library-insights-stack">
            <CollectionInsightSidebar collection={allHydrated} showCostBasis={true} />
          </div>
        </aside>
      </section>

      {/* Catalog-link picker modal - opens when the user clicks "Choose match…"
          or "Search…" on a row in the catalog-linking audit panel. */}
      {detailItem && (
        <LibraryBookDetails
          item={detailItem}
          comic={detailItem.comic}
          grade={gradeData[detailItem.id] ?? gradeFromItem(detailItem)}
          marketValue={marketValues[detailItem.id]}
          isPublicPreview={isPublicPreview}
          boxes={boxes}
          userId={user.id}
          onClose={closeDetails}
          onPrevious={() => stepDetails(-1)}
          onNext={() => stepDetails(1)}
          hasPrevious={detailItems.findIndex((item) => item.id === detailItem.id) > 0}
          hasNext={detailItems.findIndex((item) => item.id === detailItem.id) < detailItems.length - 1}
          onVersionChange={(changed) => { markIssueStale(changed?.gcd_issue_id); refreshLibrary({ background: true }); }}
          onSave={(updated) => { setGradeData((prev) => ({ ...prev, [detailItem.id]: { ...gradeFromItem(detailItem), ...prev[detailItem.id], ...updated } })); refreshLibrary({ background: true }); }}
          onMove={moveBook}
          onToggleForSale={() => toggleForSale(detailItem)}
          marketplaceAllowed={marketplaceAllowed || marketplaceAccessLoading}
          onOpenListing={() => setEditing({ listing: myListings[detailItem.id], title: `${detailItem.comic.title}${issueNumberSuffix(detailItem.comic.issueNumber)}`, estValue: marketValues[detailItem.id]?.value ?? null })}
          onSold={saleRecorded}
          onUnlink={() => handleUnlinkRow(detailItem)}
          onLink={!isPublicPreview && isUnlinkedForSale(detailItem) ? <button type="button" className="library-row-btn" onClick={() => setPickerEntry({ collection_id: detailItem.id, comic: { series_title: detailItem.comic.title, issue_number: detailItem.comic.issueNumber, release_year: detailItem.comic.year } })}>Link to catalog</button> : null}
          getHref={getLibraryHref}
          canonicalCover={detailItem.comic.cover || null}
          shareCover={Boolean(detailItem.gcd_issue_id) && isBlankCover(detailItem.comic.cover)}
          unlinkedNotice={null}
          cover={resolveUserCover((gradeData[detailItem.id] ?? gradeFromItem(detailItem)).user_cover_url) || null}
          boxChip={<BoxChip item={detailItem} boxes={boxes} />}
          listingPriceCents={myListings[detailItem.id]?.price_cents ?? null}
        />
      )}

      {selecting && canSelect && (
        <LibrarySelectBar
          picked={pickedItems}
          pageCount={pageItemIds.length}
          allPicked={pageItemIds.length > 0 && pageItemIds.every((id) => picked.has(id))}
          onPickPage={() => setPicked((current) => new Set([...current, ...pageItemIds]))}
          onClear={() => setPicked(new Set())}
          onDone={stopSelecting}
          boxes={boxes}
          onMove={bulkMove}
          onSale={bulkSale}
          marketplaceAllowed={marketplaceAllowed || marketplaceAccessLoading}
          onAddToList={bulkAddToList}
          onRemove={bulkRemove}
        />
      )}

      {pickerEntry && (
        <CatalogLinkPicker
          entry={pickerEntry}
          userId={user.id}
          onApply={(gcd_issue_id) => handleApplySingleLink(pickerEntry.collection_id, gcd_issue_id)}
          onClose={() => setPickerEntry(null)}
        />
      )}
    </main>
  );
}
