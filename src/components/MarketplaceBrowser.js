"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLibrary } from "@/context/LibraryContext";
import { useMarketplaceAccess } from "@/lib/useMarketplaceAccess";
import { coverThumb } from "@/lib/coverThumb";
import { conditionLabel, offerHref, formatValue, shippingLabel, contactLabel, listingName, listingNumber } from "@/lib/marketplaceFormat";
import { CreditCard, ShieldCheck, Truck } from "lucide-react";
import { TRUST_POINTS, communityLine, discountLabel, isAtGuide, isUnderGuide, totalWithShipping } from "@/lib/marketplaceDeals";
import { saleTagLine } from "@/lib/sellerSales";
import {
  FILTER_KEYS,
  SORTS,
  facetCounts,
  filterLabel,
  filterListings,
  isBrowsing,
  landingSections,
  paginate,
  readFilters,
  sortListings,
  wantlistMatches,
} from "@/lib/marketplaceFacets";

// /marketplace, Discogs style. With no search or filter it's a short landing
// page of shelves (just listed, most wanted, highest priced, publishers, most
// books listed). Searching or picking any filter switches to browse mode: facet
// sidebar with live counts, a compact one-row-per-copy list, sort, pages.
// All state lives in the URL so back/forward and shared links just work.

const FACET_TITLES = {
  show: "Show",
  publisher: "Publisher",
  series: "Series",
  format: "Format",
  grade: "Grade",
  decade: "Decade",
  price: "Price",
};

function hrefWith(params, changes) {
  const next = new URLSearchParams(params.toString());
  for (const [k, v] of Object.entries(changes)) {
    if (v == null || v === "") next.delete(k);
    else next.set(k, v);
  }
  // Any change other than paging goes back to page one; a new publisher
  // clears the series picked under the old one.
  if (!("page" in changes)) next.delete("page");
  if ("publisher" in changes) next.delete("series");
  const qs = next.toString();
  return qs ? `/marketplace?${qs}` : "/marketplace";
}

function GuideLine({ l }) {
  if (!l.guide?.url) return null;
  return <span className="mk-guide"><a href={l.guide.url} target="_blank" rel="noopener" title="PriceCharting guide value">Guide {formatValue(l.guide.value)}</a> <small>PriceCharting</small></span>;
}

const TRUST_ICONS = { card: CreditCard, truck: Truck, shield: ShieldCheck };

function TrustStrip() {
  return (
    <div className="mk-trust">
      {TRUST_POINTS.map(([icon, title, copy]) => {
        const Icon = TRUST_ICONS[icon];
        return (
          <div className="mk-trust-item" key={title}>
            <Icon aria-hidden="true" />
            <span>
              <b>{title}</b>
              <small>{copy}</small>
            </span>
          </div>
        );
      })}
      <Link href="/trust" className="mk-trust-link">
        How buying works
      </Link>
    </div>
  );
}

// The series name can shorten; the number never does, because it's what
// tells one book from the next.
function Title({ l }) {
  const number = listingNumber(l);
  return (
    <>
      <span className="mk-title-name">{l.title}</span>
      {number && <span className="mk-title-num"> {number}</span>}
    </>
  );
}

function Card({ l, issueLink = false }) {
  const href = issueLink ? l.href : l.listingHref;
  return (
    <li className="mk-card">
      <Link prefetch={false} href={href} className="mk-card-cover">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={coverThumb(l.cover || "/fallback-cover.png")} alt={listingName(l)} loading="lazy" />
        {l.key && <span className="mk-card-key">KEY</span>}
        {l.buyNow && <span className="mk-card-buy">Buy now</span>}
      </Link>
      <Link prefetch={false} href={href} className="mk-card-title" title={listingName(l)}>
        <Title l={l} />
      </Link>
      <span className="mk-card-meta">
        {conditionLabel(l)}
        {l.year ? ` · ${l.year}` : ""}
      </span>
      {!issueLink && (
        <>
          <span className="mk-price">
            <b>{l.price != null ? formatValue(l.price) : "Offers"}</b>
            {l.regularPrice != null && <s className="mk-was">{formatValue(l.regularPrice)}</s>}
            {l.price != null && <em>{shippingLabel(l) ?? "Shipping not set"}</em>}
          </span>
          {l.regularPrice != null && <span className="mk-sale" title={saleTagLine(l)}>{saleTagLine(l)}</span>}
          {isUnderGuide(l) && <span className="mk-discount">{discountLabel(l)}</span>}
          {!isAtGuide(l) && <GuideLine l={l} />}
          <Link prefetch={false} href={`/u/${encodeURIComponent(l.seller)}`} className="mk-card-seller">
            @{l.seller}
          </Link>
        </>
      )}
    </li>
  );
}

function Shelf({ title, items, more, note, issueLinks = false }) {
  if (!items.length) return null;
  return (
    <section className="mk-shelf">
      <div className="mk-shelf-head">
        <h2>{title}</h2>
        {note && <span className="mk-shelf-note">{note}</span>}
        {more && (
          <Link prefetch={false} href={more} className="mk-more">
            See all
          </Link>
        )}
      </div>
      <ul className="mk-cards">
        {items.map((l) => (
          <Card key={l.id} l={l} issueLink={issueLinks} />
        ))}
      </ul>
    </section>
  );
}

function Landing({ listings, params, wanted }) {
  const s = landingSections(listings);
  const wantedForFront = wanted.filter((listing) => listing.price != null && (listing.photoCount > 0 || listing.cover));
  return (
    <div className="mk-landing">
      {wantedForFront.length >= 4 && (
        <Shelf
          title="From your wantlist"
          note={`${wantedForFront.length} ${wantedForFront.length === 1 ? "copy" : "copies"} for sale, cheapest first`}
          items={wantedForFront.slice(0, 6)}
          more={wantedForFront.length > 6 ? hrefWith(params, { wants: "1" }) : null}
        />
      )}
      <Shelf title="Buy now" items={s.buyNow} more={hrefWith(params, { show: "buynow" })} />
      <Shelf title="Under guide" note="Priced below the PriceCharting guide" items={s.underGuide} more={hrefWith(params, { show: "underguide", sort: "deal" })} />
      <Shelf title="Key issues for sale" items={s.keys} more={hrefWith(params, { show: "keys" })} />
      <Shelf title="Just listed" items={s.justListed} more={hrefWith(params, { view: "all", sort: "newest" })} />

      <section className="mk-shelf">
        <div className="mk-shelf-head">
          <h2>Shop by publisher</h2>
        </div>
        <ul className="mk-pubs">
          {s.publishers.map(([p, n]) => (
            <li key={p}>
              <Link prefetch={false} href={hrefWith(params, { publisher: p })}>
                <span>{filterLabel("publisher", p)}</span>
                <em>{n.toLocaleString("en-US")}</em>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {s.mostWanted.length > 0 ? (
        <Shelf title="Most wanted" note="On the most wantlists right now" items={s.mostWanted} />
      ) : (
        <Shelf title="Most wanted, not for sale yet" items={s.mostWantedNotForSale} issueLinks />
      )}
      <Shelf title="Highest priced" items={s.mostValuable} more={hrefWith(params, { view: "all", sort: "value-desc" })} />

      {s.sellers.length > 0 && (
        <section className="mk-shelf">
          <div className="mk-shelf-head">
            <h2>Most books listed</h2>
          </div>
          <ul className="mk-sellers">
            {s.sellers.map(([name, n]) => (
              <li key={name}>
                <Link prefetch={false} href={`/u/${encodeURIComponent(name)}?tab=for_sale`}>
                  <span>@{name}</span>
                  <em>
                    {n.toLocaleString("en-US")} book{n === 1 ? "" : "s"}
                    {listings.find((l) => l.seller === name)?.sellerRating ? ` · ${listings.find((l) => l.seller === name).sellerRating}` : ""}
                  </em>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Facet({ name, entries, selected, params }) {
  const [open, setOpen] = useState(false);
  if (!entries?.length) return null;
  const LIMIT = 8;
  const shown = open || entries.length <= LIMIT ? entries : entries.slice(0, LIMIT);
  return (
    <div className="mk-facet">
      <h3>{FACET_TITLES[name]}</h3>
      <ul>
        {shown.map(([value, n]) => {
          const on = selected === value;
          return (
            <li key={value}>
              <Link
                prefetch={false}
                scroll={false}
                href={hrefWith(params, { [name]: on ? null : value })}
                className={on ? "is-on" : ""}
                aria-current={on ? "true" : undefined}
              >
                <span>{filterLabel(name, value)}</span>
                <em>{n.toLocaleString("en-US")}</em>
              </Link>
            </li>
          );
        })}
      </ul>
      {entries.length > LIMIT && (
        <button type="button" className="mk-facet-more" onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : `Show all ${entries.length}`}
        </button>
      )}
    </div>
  );
}

// One copy for sale, laid out like a Discogs sell-list row: the book and
// this copy's condition, the seller's record, then price, guide and action.
function Row({ l, marketplaceAllowed }) {
  const total = totalWithShipping(l);
  const community = communityLine(l.community);
  const sales = l.sellerSales ?? 0;
  return (
    <li className="mk-row">
      <Link prefetch={false} href={l.listingHref} className="mk-row-cover">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={coverThumb(l.cover || "/fallback-cover.png")} alt="" loading="lazy" />
      </Link>

      <div className="mk-row-main">
        <Link prefetch={false} href={l.listingHref} className="mk-row-title" title={listingName(l)}>
          <Title l={l} />
        </Link>
        <span className="mk-row-meta">
          {[l.publisher ? filterLabel("publisher", l.publisher) : null, l.year, l.variant].filter(Boolean).join(" · ")}
        </span>
        <span className="mk-row-sub">
          <span className={`mk-cond${l.slab ? " is-slab" : ""}`}>{conditionLabel(l)}</span>
          {l.key && <span className="mk-chip-key">Key</span>}
          {l.signed && <span className="mk-chip">Signed</span>}
          {l.restored && <span className="mk-chip is-warn">Restored</span>}
          {l.photoCount > 0 && (
            <span className="mk-chip">
              {l.photoCount} photo{l.photoCount === 1 ? "" : "s"}
            </span>
          )}
        </span>
        {l.key && (l.key.reason || l.key.character) && <span className="mk-keyline">{l.key.reason || l.key.character}</span>}
        {l.notes && <span className="mk-row-notes">&ldquo;{l.notes}&rdquo;</span>}
        {community && <span className="mk-row-activity">{community}</span>}
      </div>

      <div className="mk-row-sellerbox">
        <Link prefetch={false} href={`/u/${encodeURIComponent(l.seller)}`} className="mk-row-seller">
          @{l.seller}
        </Link>
        {l.sellerRating ? <span>{l.sellerRating}</span> : sales === 0 ? <span>New seller</span> : null}
        {sales > 0 && (
          <span>
            {sales.toLocaleString("en-US")} {sales === 1 ? "sale" : "sales"}
          </span>
        )}
        {l.sellerFounder && <small>Founding Collector</small>}
      </div>

      <div className="mk-row-buy">
        <span className={`mk-price${l.price == null ? " is-offers" : ""}`}>
          <b>{l.price != null ? formatValue(l.price) : "Open to offers"}</b>
          {l.regularPrice != null && <s className="mk-was">{formatValue(l.regularPrice)}</s>}
        </span>
        {l.regularPrice != null && <span className="mk-sale">{saleTagLine(l)}</span>}
        {l.price != null && <span className="mk-ship">{shippingLabel(l) ?? "Shipping not set"}</span>}
        {total != null && l.shipping > 0 && <span className="mk-total">{formatValue(total)} total</span>}
        {isUnderGuide(l) && <span className="mk-discount">{discountLabel(l)}</span>}
        {!isAtGuide(l) && <GuideLine l={l} />}
        {marketplaceAllowed ? (l.buyNow ? (
          <>
            <Link prefetch={false} href={l.listingHref} className="mk-buy-now">
              Buy now
            </Link>
            {l.acceptsOffers && (
              <Link prefetch={false} href={offerHref(l)} className="mk-offer-link">
                Make an offer
              </Link>
            )}
          </>
        ) : (
          <Link prefetch={false} href={offerHref(l)} className="mk-offer">
            {contactLabel(l)}
          </Link>
        )) : <span className="mk-offer-muted">Buying and offers are open to approved members for now.</span>}
      </div>
    </li>
  );
}

function Pager({ page, pages, params }) {
  if (pages <= 1) return null;
  const nums = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  return (
    <nav className="mk-pager" aria-label="Pages">
      {page > 1 && <Link prefetch={false} href={hrefWith(params, { page: page - 1 })}>Previous</Link>}
      {nums.map((n, i) => (
        <span key={n}>
          {i > 0 && n - nums[i - 1] > 1 && <span className="mk-gap">…</span>}
          {n === page ? (
            <b aria-current="page">{n}</b>
          ) : (
            <Link prefetch={false} href={hrefWith(params, { page: n })}>{n}</Link>
          )}
        </span>
      ))}
      {page < pages && <Link prefetch={false} href={hrefWith(params, { page: page + 1 })}>Next</Link>}
    </nav>
  );
}

function Browse({ listings: all, f, params, wanted }) {
  const router = useRouter();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { allowed, signedIn, loading: accessLoading } = useMarketplaceAccess();
  const marketplaceAllowed = !signedIn || accessLoading || allowed;
  // "From your wantlist" narrows everything below it, facets included.
  const listings = f.wants ? wanted : all;
  const counts = facetCounts(listings, f);
  const results = sortListings(filterListings(listings, f), f.sort, f.q);
  const { items, page, pages, total } = paginate(results, f.page);
  const active = FILTER_KEYS.filter((k) => f[k]);

  return (
    <div className="mk-browse">
      <aside className={`mk-side${filtersOpen ? " is-open" : ""}`} aria-label="Filters">
        {FILTER_KEYS.map((k) => (
          <Facet key={k} name={k} entries={counts[k]} selected={f[k]} params={params} />
        ))}
      </aside>

      <section className="mk-results">
        <div className="mk-bar">
          <p className="mk-count">
            <b>{total.toLocaleString("en-US")}</b> {total === 1 ? "copy" : "copies"}
            {f.q ? <> for &ldquo;{f.q}&rdquo;</> : null}
          </p>
          <button type="button" className="mk-filters-btn" onClick={() => setFiltersOpen((v) => !v)} aria-expanded={filtersOpen}>
            Filters{active.length ? ` (${active.length})` : ""}
          </button>
          <label className="mk-sort">
            <span>Sort</span>
            <select value={f.sort} onChange={(e) => router.push(hrefWith(params, { sort: e.target.value }), { scroll: false })}>
              {Object.entries(SORTS).filter(([v]) => v !== "relevance" || f.q).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {(active.length > 0 || f.q || f.wants) && (
          <div className="mk-chips">
            {f.wants && (
              <Link prefetch={false} scroll={false} href={hrefWith(params, { wants: null })}>
                From your wantlist <span aria-hidden="true">×</span>
              </Link>
            )}
            {f.q && (
              <Link prefetch={false} scroll={false} href={hrefWith(params, { q: null })}>
                &ldquo;{f.q}&rdquo; <span aria-hidden="true">×</span>
              </Link>
            )}
            {active.map((k) => (
              <Link key={k} prefetch={false} scroll={false} href={hrefWith(params, { [k]: null })}>
                {filterLabel(k, f[k])} <span aria-hidden="true">×</span>
              </Link>
            ))}
            <Link prefetch={false} scroll={false} href="/marketplace?view=all" className="mk-clear">
              Clear all
            </Link>
          </div>
        )}

        {items.length === 0 ? (
          <p className="mk-empty">Nothing matches. Try removing a filter.</p>
        ) : (
          <ul className="mk-rows">
            {items.map((l) => (
              <Row key={l.id} l={l} marketplaceAllowed={marketplaceAllowed} />
            ))}
          </ul>
        )}
        <Pager page={page} pages={pages} params={params} />
      </section>
    </div>
  );
}

function SearchBox({ f, params }) {
  const router = useRouter();
  return (
    <form
      className="mk-search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const q = new FormData(e.currentTarget).get("q")?.toString().trim() ?? "";
        router.push(hrefWith(params, { q: q || null, view: q ? null : "all" }));
      }}
    >
      <input
        key={f.q}
        name="q"
        type="search"
        defaultValue={f.q}
        placeholder="Search by title, issue, or seller"
        aria-label="Search the marketplace"
      />
      <button type="submit">Search</button>
    </form>
  );
}

function MarketplaceView({ listings, params }) {
  const { user, profile } = useAuth();
  const { collections } = useLibrary();
  // Your wantlist's catalog issues, matched against what's for sale.
  const wanted = useMemo(() => {
    if (!user) return [];
    const ids = new Set(
      (collections ?? []).filter((c) => c.status === "wishlist" && c.gcd_issue_id != null).map((c) => Number(c.gcd_issue_id))
    );
    return wantlistMatches(listings, ids, profile?.username);
  }, [user, collections, listings, profile?.username]);
  const f = readFilters(params);
  const browsing = isBrowsing(f) || params.get("view") === "all";
  const priced = listings.filter((l) => l.price != null).length;
  const sellers = new Set(listings.map((l) => l.sellerId || l.seller)).size;
  const underGuide = listings.filter(isUnderGuide).length;

  return (
    <div className="mk">
      <header className="mk-head">
        <div className="mk-head-row">
          <h1>
            {browsing ? (
              <Link prefetch={false} href="/marketplace">
                Marketplace
              </Link>
            ) : (
              "Marketplace"
            )}
            <span className="mk-beta">Beta</span>
          </h1>
          <Link href="/library?tab=for_sale" className="mk-sell">
            Sell from your collection
          </Link>
        </div>
        {!browsing && <p className="mk-pitch">Comics from collectors&apos; own shelves. Pay by card through Stripe. No buyer fees.</p>}
        <SearchBox f={f} params={params} />
        {!browsing && listings.length > 0 && (
          <p className="mk-stats mk-stat-chips">
            <span>{priced.toLocaleString("en-US")} with a price</span>
            <span>{listings.length.toLocaleString("en-US")} listed</span>
            <span>{sellers.toLocaleString("en-US")} sellers</span>
            {underGuide > 0 && <span>{underGuide.toLocaleString("en-US")} under guide</span>}
            <Link prefetch={false} href="/marketplace?view=all">
              Browse everything
            </Link>
          </p>
        )}
      </header>
      {!browsing && listings.length > 0 && <TrustStrip />}

      {listings.length === 0 ? (
        <p className="mk-empty">
          Nothing listed yet. Be the first: open your <Link href="/library">library</Link> and mark a book for sale.
        </p>
      ) : browsing ? (
        <Browse listings={listings} f={f} params={params} wanted={wanted} />
      ) : (
        <Landing listings={listings} params={params} wanted={wanted} />
      )}
    </div>
  );
}

function WithParams({ listings }) {
  const params = useSearchParams();
  return <MarketplaceView listings={listings} params={params} />;
}

// The page is statically rendered; the landing view doubles as the
// fallback so the HTML has real content before the URL is read.
export default function MarketplaceBrowser({ listings }) {
  return (
    <Suspense fallback={<MarketplaceView listings={listings} params={new URLSearchParams()} />}>
      <WithParams listings={listings} />
    </Suspense>
  );
}
