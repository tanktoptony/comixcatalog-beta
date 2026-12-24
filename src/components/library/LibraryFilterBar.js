"use client";

// One row of filters above the books (Dec 22, 2026). It replaced the left
// sidebar's search box, publisher dropdown, box dropdown and the second,
// duplicate list of publisher buttons, so the books get the full width.
// Phones keep their own Search & filter sheet (LibraryMobileBar).

import { boxTitle } from "@/lib/boxes";
import { gradeKindLabel } from "@/lib/libraryFilters";

const SORTS = [
  ["title-asc", "Title A to Z"],
  ["title-desc", "Title Z to A"],
  ["value-desc", "Highest value"],
  ["year-desc", "Newest first"],
  ["year-asc", "Oldest first"],
  ["added-desc", "Recently added"],
  ["issue-asc", "Issue low to high"],
  ["issue-desc", "Issue high to low"],
];

function FilterSelect({ label, value, onChange, allLabel, options }) {
  const active = value !== "all";
  return (
    <label className={`library-filter-pick ${active ? "is-active" : ""}`}>
      <span className="library-filter-pick-label">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="all">{allLabel}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}{option.count != null ? ` (${option.count})` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function LibraryFilterBar({
  tab,
  count,
  search, setSearch,
  publishers, publisherFilter, setPublisherFilter,
  boxes, noBoxCount, boxFilter, setBoxFilter,
  decades, decadeFilter, setDecadeFilter,
  gradeCounts, gradeFilter, setGradeFilter,
  sortBy, setSortBy,
  viewMode, updateViewMode,
}) {
  const showBoxes = (tab === "owned" || tab === "for_sale") && Array.isArray(boxes);
  const showGrade = tab !== "wishlist" && gradeCounts;
  const box = showBoxes && boxFilter !== "all" && boxFilter !== "none" ? boxes.find((b) => b.id === boxFilter) : null;

  const chips = [];
  if (search.trim()) chips.push({ key: "q", label: `“${search.trim()}”`, clear: () => setSearch("") });
  if (publisherFilter !== "all") chips.push({ key: "pub", label: publisherFilter, clear: () => setPublisherFilter("all") });
  if (showBoxes && boxFilter !== "all") chips.push({ key: "box", label: boxFilter === "none" ? "Not in a box" : box ? boxTitle(box) : "Box", clear: () => setBoxFilter("all") });
  if (decadeFilter !== "all") chips.push({ key: "dec", label: decadeFilter === "none" ? "No year" : `${decadeFilter}s`, clear: () => setDecadeFilter("all") });
  if (showGrade && gradeFilter !== "all") chips.push({ key: "grade", label: gradeKindLabel(gradeFilter), clear: () => setGradeFilter("all") });

  const noun = tab === "owned" ? "collection" : tab === "for_sale" ? "books for sale" : "wantlist";

  return (
    <div className="library-filter-bar">
      <div className="library-filter-row">
        <input
          className="library-filter-search"
          type="search"
          placeholder={`Search your ${noun}`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label={`Search your ${noun}`}
        />
        <FilterSelect
          label="Publisher"
          value={publisherFilter}
          onChange={setPublisherFilter}
          allLabel="All"
          options={publishers.map((p) => ({ value: p.name, label: p.name, count: p.count }))}
        />
        {showBoxes && (
          <FilterSelect
            label="Box"
            value={boxFilter}
            onChange={(value) => { if (value === "manage") { window.location.href = "/library/boxes"; return; } setBoxFilter(value); }}
            allLabel="All"
            options={[
              { value: "none", label: "Not in a box", count: noBoxCount },
              ...boxes.map((b) => ({ value: b.id, label: boxTitle(b), count: b.count || 0 })),
              { value: "manage", label: "Manage boxes..." },
            ]}
          />
        )}
        <FilterSelect
          label="Decade"
          value={decadeFilter}
          onChange={setDecadeFilter}
          allLabel="All"
          options={decades}
        />
        {showGrade && (
          <FilterSelect
            label="Grade"
            value={gradeFilter}
            onChange={setGradeFilter}
            allLabel="Any"
            options={gradeCounts}
          />
        )}
        <div className="library-filter-end">
          <label className="library-filter-pick">
            <span className="library-filter-pick-label">Sort</span>
            <select value={sortBy} onChange={(event) => setSortBy(event.target.value)}>
              {SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="library-view-toggle" role="group" aria-label="View">
            {[["shelf", "Series"], ["grid", "Grid"], ["list", "List"]].map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={`library-view-btn ${viewMode === value ? "active" : ""}`}
                aria-pressed={viewMode === value}
                onClick={() => updateViewMode(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="library-filter-summary">
        <span className="library-filter-count">{count.toLocaleString("en-US")} {count === 1 ? "book" : "books"}</span>
        {chips.map((chip) => (
          <button key={chip.key} type="button" className="library-filter-chip-active" onClick={chip.clear} aria-label={`Remove filter ${chip.label}`}>
            {chip.label} <span aria-hidden="true">×</span>
          </button>
        ))}
        {chips.length > 1 && (
          <button type="button" className="library-filter-clear" onClick={() => chips.forEach((chip) => chip.clear())}>
            Clear all
          </button>
        )}
      </div>
    </div>
  );
}
