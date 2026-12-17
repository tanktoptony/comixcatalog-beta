import CoverScanner from "@/components/CoverScanner";
import Link from "next/link";

export const metadata = {
  title: "Scan comics",
  description: "Scan a comic cover or barcode and find the issue in the catalog.",
};

// A destination for "Scan a cover": the homepage hero and the library link
// here, so the scanner isn't only findable on /search.
export default function ScanPage() {
  return (
    <main className="scan-page">
      <header className="scan-intro">
        <p className="scan-kicker">Scan comics</p>
        <h1 className="scan-title">Scan it. We&apos;ll find the issue.</h1>
        <p className="scan-lede">Use the cover or the barcode to find a comic in the catalog, then add it to your collection or wantlist.</p>
      </header>
      <aside className="scan-callout scan-request-callout">
        Can&apos;t find your book? <Link href="/request?from=scan">Request it and it goes to the front of the queue.</Link>
      </aside>
      <CoverScanner />
      <p className="scan-request-footer">
        Still no match? <Link href="/request?from=scan">Request this book.</Link>
      </p>
      <ul className="scan-tips" aria-label="Tips for a good scan">
        <li><strong>Whole cover in frame.</strong> Corners in, title readable.</li>
        <li><strong>Good light, no glare.</strong> Slide it out of the bag if the plastic shines.</li>
        <li><strong>One book per photo.</strong> Keep other covers out of the shot.</li>
      </ul>
      {/* Most book requests were for books already in the catalog (Dec 2026),
          typed the way the cover prints them. Every tip here has to stay
          true to how search and the scanner work. */}
      <section className="find-tips" aria-labelledby="find-tips-title">
        <p className="scan-kicker">Can&apos;t find a book?</p>
        <h2 id="find-tips-title" className="find-tips-title">Five ways to find it fast</h2>
        <ol className="find-tips-list">
          <li><strong>Scan the barcode first.</strong> It names the exact issue, newsstand copies included. The cover photo is the backup.</li>
          <li><strong>Search the name inside the book.</strong> The small print on the first page is the official title. &ldquo;Peter Parker, the Spectacular Spider-Man #84&rdquo; is filed as Spectacular Spider-Man #84.</li>
          <li><strong>Use the year, not &ldquo;Vol.&rdquo;</strong> Title, year the series started, issue: <em>Uncanny X-Men 2019 17</em>.</li>
          <li><strong>Giveaways go by their own name.</strong> For Free Comic Book Day books and one-shots, search the book&apos;s name, like <em>Tons of Strange</em>.</li>
          <li><strong>Find the regular issue for variants.</strong> Every cover and printing is listed on its issue page under Versions.</li>
        </ol>
        <p className="find-tips-footer">Still stuck? <Link href="/request?from=scan">Request it</Link> and we&apos;ll add it or point you to it.</p>
      </section>
    </main>
  );
}
