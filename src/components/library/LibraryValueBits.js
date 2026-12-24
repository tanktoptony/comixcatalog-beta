"use client";

// The "Worth" part of a book's meta line: the member's own estimate, else
// the PriceCharting guide (always linked, per PriceCharting's terms) or the
// comps/cover-price estimate with its honest label. Shared by the List rows
// and the book details drawer so both read the same. Renders fragments with
// "•" separators, so the caller wraps it in a flex meta line.

export default function LibraryValueBits({ liveGrade, mv }) {
  return (
    <>
      {liveGrade.market_value != null && (
        <>
          <span>•</span>
          <span style={{ color: "var(--cc-gold)" }} title="Market value (your estimate)">
            Worth ${Number(liveGrade.market_value).toFixed(2)}
          </span>
        </>
      )}
      {/* Auto-value - only when no user override exists.
          Sources, distinguished by source field:
            pricecharting → PriceCharting guide at this copy's grade
            market-comp → median of recent eBay sold-comps
            cover-price → era-based floor estimate (no comps yet) */}
      {liveGrade.market_value == null &&
        mv?.source === "pricecharting" &&
        mv?.value != null && (() => {
          // PriceCharting's terms: every price shown cites
          // them with a link to that book's page.
          const graded = mv.grade_used && mv.grade_used !== "ungraded";
          const label = `${mv.regular_cover ? "regular cover, " : ""}${graded ? mv.grade_used : "raw"}, PriceCharting`;
          const tooltip = graded
            ? `PriceCharting guide value for a ${mv.grade_used} copy${mv.regular_cover ? ". No guide price for this variant, so this is the regular cover's" : ""}.`
            : `PriceCharting guide value for a raw copy${mv.condition_unknown ? ". Set a grade to match your copy's condition" : ""}${mv.regular_cover ? ". No guide price for this variant, so this is the regular cover's" : ""}.`;
          return (
            <>
              <span>•</span>
              <span style={{ color: "var(--cc-gold)" }} title={tooltip}>
                Worth ~${Number(mv.value).toFixed(2)}{" "}
                <a
                  href={mv.url}
                  target="_blank"
                  rel="noopener"
                  style={{ opacity: 0.7, fontSize: "0.85em", color: "inherit" }}
                >
                  ({label})
                </a>
              </span>
              {mv.graded_at && (
                <>
                  <span>•</span>
                  <a
                    href={mv.url}
                    target="_blank"
                    rel="noopener"
                    style={{ opacity: 0.8, color: "inherit" }}
                    title={`PriceCharting price for a copy professionally graded ${mv.graded_at.grade}. Your copy is raw, so this isn't in your total.`}
                  >
                    Graded {mv.graded_at.grade}: ${Number(mv.graded_at.value).toFixed(2)}
                  </a>
                </>
              )}
            </>
          );
        })()}
      {liveGrade.market_value == null &&
        mv?.source !== "pricecharting" &&
        mv?.value != null && (() => {
          const isComp = mv.source === "market-comp";
          // Browse API gives active asking prices, not sold.
          // Disclose that honestly so collectors don't treat
          // "median asking" as "actual market value."
          const isListed = isComp && mv.comp_source === "ebay-listed";
          const isSold   = isComp && mv.comp_source === "ebay";
          let tooltip, label;
          // A pooled estimate for a book nobody graded. It
          // must not read like a same-bucket median: it is
          // drawn from raw copies in every condition, so the
          // label says so and the tooltip says how to make
          // it precise.
          if (isComp && mv.condition_unknown) {
            tooltip = `Estimated from ${mv.sample_size} raw ${isListed ? "listing" : "sale"}${mv.sample_size === 1 ? "" : "s"} of this issue across all conditions, because no grade is recorded for your copy. Deliberately conservative - set a grade to get a value matched to your actual condition.`;
            label = `est. ungraded, ${mv.sample_size}`;
          } else if (isSold) {
            tooltip = `Median of ${mv.sample_size} recent sold listing${mv.sample_size === 1 ? "" : "s"} in bucket ${mv.bucket_used}${mv.fallback ? " (fallback bucket)" : ""}`;
            label = `auto, ${mv.sample_size} ${mv.sample_size === 1 ? "sale" : "sales"}`;
          } else if (isListed) {
            tooltip = `Median of ${mv.sample_size} active eBay listing${mv.sample_size === 1 ? "" : "s"} in bucket ${mv.bucket_used}. Asking prices, not sold, so they typically skew high. We do not have sold-price data yet.`;
            label = `asking, ${mv.sample_size} ${mv.sample_size === 1 ? "listing" : "listings"}`;
          } else if (isComp) {
            tooltip = `Median of ${mv.sample_size} comp${mv.sample_size === 1 ? "" : "s"} in bucket ${mv.bucket_used}`;
            label = `auto, ${mv.sample_size}`;
          } else {
            tooltip = "No recent sales data yet - showing era-based cover-price floor. Real comps will replace this once eBay data is fetched.";
            label = "cover price";
          }
          if (mv.regular_cover) {
            tooltip = `${tooltip}. No recent sales of this variant, so this is the regular cover's value.`;
            label = `regular cover, ${label}`;
          }
          return (
            <>
              <span>•</span>
              <span style={{ color: "var(--cc-gold)" }} title={tooltip}>
                Worth ~${Number(mv.value).toFixed(2)}{" "}
                <span style={{ opacity: 0.6, fontSize: "0.85em" }}>
                  ({label})
                </span>
              </span>
            </>
          );
        })()}
    </>
  );
}
