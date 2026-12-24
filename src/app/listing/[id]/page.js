import Link from "next/link";
import { notFound } from "next/navigation";
import { getListing, getListingsForIssue } from "@/lib/marketplace";
import { conditionLabel, contactLabel, formatValue, listingName, offerHref, shippingLabel } from "@/lib/marketplaceFormat";
import { SITE_URL } from "@/lib/siteUrl";
import ListingGallery from "@/components/ListingGallery";
import { safeJsonLd } from "@/lib/jsonLd";
import ReportButton from "@/components/ReportButton";
import MarkSoldButton from "@/components/MarkSoldButton";
import BuyNowButton from "@/components/BuyNowButton";
import { TRUST_POINTS as TRUST_COPY, communityLine, discountLabel, guideGradeLabel, isUnderGuide, totalWithShipping } from "@/lib/marketplaceDeals";
import { CreditCard, ShieldCheck, Truck } from "lucide-react";
import { saleTagLine } from "@/lib/sellerSales";
import { DEFECTS } from "@/lib/sellerPromise";

// One copy for sale, Discogs item-page style: the copy, its condition, the
// seller, the price, and the way to buy (Buy now when checkout takes the
// copy, otherwise an offer or a message). Server-rendered from the cached
// listing read.

export const revalidate = 120;

const TRUST_ICONS = { card: CreditCard, truck: Truck, shield: ShieldCheck };
const TRUST_POINTS = TRUST_COPY.map(([icon, title, copy]) => [TRUST_ICONS[icon], title, copy]);

const titleOf = listingName;

export async function generateMetadata({ params }) {
  const { id } = await params;
  const l = await getListing(id).catch(() => null);
  if (!l) return { title: "Listing not found" };
  const price = l.price != null ? formatValue(l.price) : null;
  const title = `${titleOf(l)}${l.year ? ` (${l.year})` : ""} for sale`;
  const description = [conditionLabel(l), price ?? "Open to offers", `from @${l.seller}`, "on ComixCatalog"].join(" · ");
  return {
    title,
    description,
    alternates: { canonical: `${SITE_URL}/listing/${id}` },
    openGraph: { title, description, url: `${SITE_URL}/listing/${id}` },
  };
}

export default async function ListingPage({ params }) {
  const { id } = await params;
  const l = await getListing(id);
  if (!l) notFound();

  const others = (await getListingsForIssue(l.gcdIssueId).catch(() => [])).filter((o) => o.id !== l.id);
  const sold = l.status === "sold";
  const reserved = l.status === "reserved";
  const since = new Date(l.sellerInfo.since).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const sales = l.sellerInfo.sales;
  const total = totalWithShipping(l);
  const pricedOthers = others.filter((o) => o.price != null);
  const otherLow = pricedOthers.length ? Math.min(...pricedOthers.map((o) => o.price)) : null;
  const offerBlock = (
    <>
      <Link href={offerHref(l)} className="lp-cta">
        {contactLabel(l)}
      </Link>
      <p className="lp-fine">The Buy now platform fee is 8% of the sale including shipping. Founding Collectors pay 5% for life. Deals by message carry no ComixCatalog fee and no ComixCatalog protection. Agreed on a price? Ask the seller to set it on the listing and use Buy now.</p>
    </>
  );

  const jsonLd =
    l.price != null && !sold
      ? {
          "@context": "https://schema.org",
          "@type": "Product",
          name: titleOf(l),
          image: l.photos?.[0]?.url || l.cover || undefined,
          description: l.notes || `${titleOf(l)}, ${conditionLabel(l)}`,
          offers: {
            "@type": "Offer",
            price: l.price.toFixed(2),
            priceCurrency: "USD",
            availability: reserved ? "https://schema.org/LimitedAvailability" : "https://schema.org/InStock",
            itemCondition: "https://schema.org/UsedCondition",
            url: `${SITE_URL}/listing/${l.id}`,
            seller: { "@type": "Person", name: l.seller },
          },
        }
      : null;

  return (
    <main className="lp">
      {jsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />}
      <nav className="lp-crumbs" aria-label="Breadcrumb">
        <Link href="/marketplace">Marketplace</Link> <span className="mk-beta">Beta</span>
        {l.publisher && (
          <>
            <span aria-hidden="true">/</span>
            <Link href={`/marketplace?publisher=${encodeURIComponent(l.publisher)}`}>{l.publisher.replace(/ Comics$/, "")}</Link>
          </>
        )}
        <span aria-hidden="true">/</span>
        <span>{titleOf(l)}</span>
      </nav>

      <div className="lp-grid">
        <div className="lp-cover">
          <ListingGallery photos={l.photos} cover={l.cover} title={titleOf(l)} />
        </div>

        <div className="lp-main">
          <h1>
            {titleOf(l)}
            {l.year ? <span> ({l.year})</span> : null}
          </h1>
          <p className="lp-sub">
            {[l.publisher, l.variant].filter(Boolean).join(" · ")}
            {" · "}
            <Link href={l.href}>See this issue in the catalog</Link>
          </p>

          <div className="lp-buy">
            {sold ? (
              <div className="lp-status">Sold</div>
            ) : (
              <>
                <div className="lp-price">
                  {l.price != null ? (
                    <b>{formatValue(l.price)}</b>
                  ) : (
                    <b>Open to offers</b>
                  )}
                  {l.regularPrice != null && <s className="lp-was">{formatValue(l.regularPrice)}</s>}
                </div>
                {l.regularPrice != null && <div className="mk-sale lp-sale">{saleTagLine(l)}</div>}
                {l.price != null && <div className="lp-ship">{shippingLabel(l) ?? "Shipping not set"}</div>}
                {total != null && l.shipping > 0 && <div className="lp-total">{formatValue(total)} total with shipping</div>}
                {l.guide?.url && (
                  <div className="lp-guide">
                    <a href={l.guide.url} target="_blank" rel="noopener">
                      Guide {formatValue(l.guide.value)}
                    </a>
                    <small>PriceCharting, {guideGradeLabel(l.guide.grade)}</small>
                    {isUnderGuide(l) && <span className="mk-discount">{discountLabel(l)}</span>}
                  </div>
                )}
                {reserved ? (
                  <div className="lp-status">On hold</div>
                ) : (
                  <BuyNowButton
                    listingId={l.id}
                    sellerId={l.sellerInfo.id}
                    buyable={l.buyNow}
                    priced={l.price != null}
                    shippingSet={l.shipping != null}
                    totalCents={Math.round(((l.price || 0) + (l.shipping || 0)) * 100)}
                    shippingCents={Math.round((l.shipping || 0) * 100)}
                    otherListings={l.sellerInfo.pricedListings}
                    seller={l.seller}
                    additionalShippingCents={l.sellerInfo.additionalShippingCents}
                    offerHref={offerHref(l)}
                    offerLabel={contactLabel(l)}
                  >
                    {offerBlock}
                  </BuyNowButton>
                )}
                <MarkSoldButton
                  collectionItemId={l.collectionId}
                  ownerId={l.sellerInfo.id}
                  className="lp-mark-sold"
                  redirectTo="/library/sold?recorded=1"
                  bookTitle={titleOf(l)}
                  bookCover={l.photos?.[0]?.url || l.cover}
                />
              </>
            )}
          </div>

          <section className="lp-block">
            <h2>Condition</h2>
            <dl className="lp-facts">
              <dt>Grade</dt>
              <dd>{conditionLabel(l)}</dd>
              {l.certNumber && (
                <>
                  <dt>Cert</dt>
                  <dd>{l.certNumber}</dd>
                </>
              )}
              <dt>Restored</dt>
              <dd>{l.restored ? "Yes" : "No"}</dd>
              <dt>Signed</dt>
              <dd>{l.signed ? "Yes" : "No"}</dd>
            </dl>
            {l.notes ? <p className="lp-notes">{l.notes}</p> : <p className="lp-muted">The seller hasn&rsquo;t added condition notes. Ask them before you buy.</p>}
            {Array.isArray(l.defects) && l.defects.length > 0 && <><p>Flaws the seller marked:</p><ul>{l.defects.map((id) => <li key={id}>{DEFECTS.find(([value]) => value === id)?.[1] ?? id}</li>)}</ul></>}
            {Array.isArray(l.defects) && l.defects.length === 0 && <p>The seller went through the defect checklist and marked no flaws.</p>}
            {l.photos.length === 0 && <p className="lp-muted">No seller photos yet, so the image is the catalog cover. Ask for photos of this exact copy.</p>}
          </section>

          {l.priceGuide && (
            <section className="lp-block">
              <h2>Price guide</h2>
              <div className="lp-guide-grid">
                {l.priceGuide.grades.map((g) => (
                  <div key={g.grade} className={g.grade === l.guide?.grade ? "is-current" : ""}>
                    <span>{g.label}</span>
                    <b>{formatValue(g.value)}</b>
                    <small>{g.name}</small>
                  </div>
                ))}
              </div>
              <p className="lp-guide-source">
                Sold-price guide by{" "}
                <a href={l.priceGuide.url} target="_blank" rel="noopener">
                  PriceCharting
                </a>
                {l.guide?.grade ? ". The highlighted grade is the one used for this copy." : "."}
              </p>
            </section>
          )}

          <section className="lp-block">
            <h2>About this issue</h2>
            {l.key && (l.key.reason || l.key.character) && <p className="lp-key">Key issue: {l.key.reason || l.key.character}</p>}
            {communityLine(l.community) && <p className="lp-muted">{communityLine(l.community)}</p>}
            {others.length > 0 && (
              <p className="lp-muted">
                {others.length.toLocaleString("en-US")} other {others.length === 1 ? "copy" : "copies"} for sale
                {otherLow != null ? `, priced from ${formatValue(otherLow)}` : ""}
              </p>
            )}
            <Link href={l.href} className="lp-link">
              See this issue in the catalog
            </Link>
          </section>

          <section className="lp-block lp-buying">
            <h2>Buying on ComixCatalog</h2>
            {TRUST_POINTS.map(([Icon, title, copy]) => (
              <div key={title}>
                <Icon aria-hidden="true" />
                <p>
                  <b>{title}</b>
                  <span>{copy}</span>
                </p>
              </div>
            ))}
            <p className="lp-no-fees">No buyer fees.</p>
            <Link href="/trust" className="lp-link">
              How buying works
            </Link>
          </section>

          <section className="lp-block lp-seller">
            <h2>Seller</h2>
            <Link href={`/u/${encodeURIComponent(l.seller)}`} className="lp-seller-card">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={l.sellerInfo.avatar} alt="" width={44} height={44} />
              <span>
                <b>@{l.seller}</b>
                <small className="lp-seller-record">
                  {sales > 0 ? `${sales.toLocaleString("en-US")} ${sales === 1 ? "sale" : "sales"}` : "New seller"}
                  {l.sellerInfo.rating ? ` · ${l.sellerInfo.rating}` : ""}
                </small>
                <small>
                  Collecting on ComixCatalog since {since}
                  {l.sellerInfo.founder ? " · Founding Collector" : ""}
                </small>
                {l.sellerInfo.promiseSince && <small><Link href="/seller-promise">Seller Promise on file since {new Date(l.sellerInfo.promiseSince).toLocaleDateString("en-US", { month: "long", year: "numeric" })}</Link></small>}
              </span>
            </Link>
            {l.sellerInfo.otherListings > 0 && (
              <Link href={`/u/${encodeURIComponent(l.seller)}?tab=for_sale`} className="lp-link">
                {l.sellerInfo.otherListings.toLocaleString("en-US")} more {l.sellerInfo.otherListings === 1 ? "book" : "books"} for sale from @{l.seller}
              </Link>
            )}
            <div className="lp-report">
              <ReportButton targetType="listing" targetId={l.id} ownerId={l.sellerInfo.id} />
            </div>
          </section>

          {others.length > 0 && (
            <section className="lp-block">
              <h2>Other copies of this issue</h2>
              <ul className="lp-others">
                {others.slice(0, 8).map((o) => (
                  <li key={o.id}>
                    <Link href={`/listing/${o.id}`}>
                      <span>{conditionLabel(o)}</span>
                      <span>@{o.seller}</span>
                      <b>{o.price != null ? formatValue(o.price) : "Offers"}</b>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
