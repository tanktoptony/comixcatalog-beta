import Link from "next/link";

export const metadata = {
  title: "Trust & Safety",
  description: "How Buy now orders are protected on ComixCatalog, what every seller promises, and how to report a problem.",
};

export default function TrustPage() {
  return (
    <main className="page-shell">
      <section className="content-panel">
        <div className="section-label badge-x">Trust</div>
        <h1>Trust & Safety</h1>
        <p>
          The ComixCatalog marketplace is in beta. Collectors list books from
          their own libraries. Priced books with a condition or slab grade, from
          sellers who have set up payouts and agreed to the <Link href="/seller-promise">Seller Promise</Link>, have a <strong>Buy now</strong> button,
          and those orders run through
          ComixCatalog. Everything else is a deal you make by message, outside
          ComixCatalog.
        </p>
        <h2>When you use Buy now</h2>
        <ul>
          <li>Every Buy now seller has agreed to the Seller Promise: honest grades with a defect checklist, photos of the exact copy, shipping on time, and making it right if a book isn&apos;t as described.</li>
          <li>From January 7, every Buy now book shows photos of the exact copy: front, back, spine and interior, plus two close-ups on books $100 and up. Slabs show the front, the back and the label.</li>
          <li>You pay by card through Stripe. We never see or store your full card number.</li>
          <li>The seller has 3 business days to ship. Orders of $50 or more ship with tracking.</li>
          <li>
            If the book never shows up, report non-receipt after the ship-by date.
            If there is still no tracking one day later, we automatically refund you.
            You can also report a book that is not as described before the order completes.
            If the claim is accepted, the seller sends you a prepaid return label.
            We refund everything you paid after the book is returned.
          </li>
          <li>The seller isn&apos;t paid until the order completes.</li>
          <li>US addresses only for now.</li>
        </ul>
        <h2>When there&apos;s no Buy now</h2>
        <ul>
          <li>ComixCatalog can only protect orders paid through Buy now. A deal settled by message and paid some other way has no ComixCatalog refund or claim.</li>
          <li>Agreed on a price by message? Ask the seller to set the listing to that price, then buy it with Buy now.</li>
          <li>If a listing has no Buy now button, ask the seller to add a price and finish payout setup so it gets one.</li>
          <li>Never pay with Friends and Family, Zelle, wire transfers, gift cards or a link someone sends you.</li>
          <li>
            For slabbed books, check the cert number on the grading company&apos;s
            website.
          </li>
          <li>
            Keep the conversation in ComixCatalog messages so there&apos;s a record.
          </li>
        </ul>
        <h2>What you can see about a seller</h2>
        <p>
          Every listing shows the seller&apos;s username, how long they&apos;ve been
          collecting on ComixCatalog, and their other books for sale. Public
          profiles show their collection, and sellers with completed Buy now
          orders show their rating and buyer feedback on their profile.
        </p>
        <h2>Something wrong?</h2>
        <p>
          If a listing or a member looks off, email{" "}
          <a href="mailto:comixcatalog@gmail.com">comixcatalog@gmail.com</a> with a
          link and we&apos;ll look into it.
        </p>
        <Link href="/marketplace" className="primary-btn">
          View Marketplace
        </Link>
      </section>
    </main>
  );
}
