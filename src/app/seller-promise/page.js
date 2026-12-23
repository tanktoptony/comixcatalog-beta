import SellerPromiseAgree from "@/components/SellerPromiseAgree";
import { DEFECTS, GRADING_GUIDE, GRADING_TIP } from "@/lib/sellerPromise";
import Link from "next/link";

export const metadata = { title: "The Seller Promise", description: "What every ComixCatalog seller agrees to before a book gets a Buy now button." };
export default function SellerPromisePage() { return <main className="page-shell"><section className="content-panel"><div className="section-label badge-x">For sellers</div><h1>The Seller Promise</h1><SellerPromiseAgree /><h2>How sellers grade</h2><ul>{GRADING_GUIDE.map(([grade, range, description]) => <li key={grade}><strong>{grade}</strong>, {range}: {description}</li>)}</ul><p>{GRADING_TIP}</p><h2>What sellers check for</h2><ul>{DEFECTS.map(([id, label]) => <li key={id}>{label}</li>)}</ul><h2>Photos of the real copy</h2><p>Every Buy now book needs photos of the exact copy: front, back, spine and interior. Books priced at $100 or more need two close-ups too, of the corners, edges, staples or any flaw. Slabbed books need the front, the back and the label.</p><Link href="/trust">Read Trust &amp; Safety</Link></section></main>; }
