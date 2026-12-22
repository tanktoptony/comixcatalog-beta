"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import qrcode from "qrcode-generator";
import { authedFetch } from "@/lib/apiClient";
import { useAuth } from "@/context/AuthContext";
import { chunk } from "@/lib/chunk";

// Box labels, black and white so they print cleanly on laser, inkjet and
// thermal shipping-label printers. Two layouts: a US Letter sheet of ten
// 2 x 4 in labels (Avery 5163 / 8163) or one 4 x 6 in label per page.
// The QR is drawn here in the browser; nothing is stored.

const PER_SHEET = 10;

function QR({ value }) {
  const qr = useMemo(() => { const code = qrcode(0, "M"); code.addData(value); code.make(); return code; }, [value]);
  const count = qr.getModuleCount();
  let d = "";
  for (let row = 0; row < count; row += 1) for (let col = 0; col < count; col += 1) if (qr.isDark(row, col)) d += `M${col + 2} ${row + 2}h1v1h-1z`;
  return <svg className="box-print-qr" viewBox={`0 0 ${count + 4} ${count + 4}`} role="img" aria-label="QR code that opens this box"><path d={d} shapeRendering="crispEdges" /></svg>;
}

function Hex() {
  return <svg className="box-print-hex" viewBox="0 0 12 12" aria-hidden="true"><polygon points="3,1 9,1 12,6 9,11 3,11 0,6" /></svg>;
}

function siteOrigin() {
  if (typeof window === "undefined") return "https://www.comixcatalog.com";
  const host = window.location.hostname;
  return host === "localhost" || host === "comixcatalog.com" || host.endsWith(".comixcatalog.com") ? window.location.origin : "https://www.comixcatalog.com";
}

function Label({ box, format }) {
  return <article className={`box-print-label box-print-label-${format}`}>
    <div className="box-print-copy">
      <div className="box-print-number">{String(box.number).padStart(2, "0")}</div>
      <strong>{box.name}</strong>
      {box.range_note && <span>{box.range_note}</span>}
      <span>{box.count || 0} {box.count === 1 ? "book" : "books"}</span>
      <div className="box-print-mark"><Hex /> COMIXCATALOG <small>code {box.code}</small></div>
    </div>
    <QR value={`${siteOrigin()}/b/${box.code}`} />
  </article>;
}

function BoxPrint() {
  const { user, loading: authLoading } = useAuth();
  const params = useSearchParams();
  const [boxes, setBoxes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [format, setFormat] = useState(params.get("format") === "4x6" ? "4x6" : "sheet");
  const idList = params.get("ids") || "";

  useEffect(() => {
    if (authLoading || !user) return;
    const ids = new Set(idList.split(",").map((id) => id.trim()).filter(Boolean));
    let active = true;
    (async () => {
      try {
        const response = await authedFetch("/api/boxes", { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Couldn't load your boxes.");
        if (active) setBoxes((data.boxes || []).filter((box) => !ids.size || ids.has(box.id)));
      } catch (err) {
        if (active) setError(err.message || "Couldn't load your boxes.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [authLoading, user, idList]);

  useEffect(() => {
    document.body.classList.add("box-printing-page");
    return () => document.body.classList.remove("box-printing-page");
  }, []);

  if (authLoading) return <div className="box-print-page"><div className="box-panel">Loading labels...</div></div>;
  if (!user) return <div className="box-print-page"><div className="box-panel"><p>Sign in to print your box labels.</p><Link className="box-button box-button-primary" href="/login?next=/library/boxes/print">Sign in</Link></div></div>;
  if (loading) return <div className="box-print-page"><div className="box-panel">Loading labels...</div></div>;

  const pages = format === "sheet" ? chunk(boxes, PER_SHEET) : boxes.map((box) => [box]);
  return <div className={`box-print-page box-print-format-${format}`}>
    <div className="box-print-toolbar">
      <div className="box-print-formats" role="group" aria-label="Label size">
        <button type="button" aria-pressed={format === "sheet"} className={format === "sheet" ? "active" : ""} onClick={() => setFormat("sheet")}>Letter sheet, 2 x 4 labels</button>
        <button type="button" aria-pressed={format === "4x6"} className={format === "4x6" ? "active" : ""} onClick={() => setFormat("4x6")}>4 x 6 label</button>
      </div>
      <button type="button" className="box-button box-button-primary" onClick={() => window.print()} disabled={!boxes.length}>Print</button>
      <p>No printer? Write the box code on the box in marker. Anyone can type it at comixcatalog.com/b.</p>
      <Link className="box-manage-link" href="/library/boxes">Back to boxes</Link>
    </div>
    {error && <p className="box-error" role="alert">{error}</p>}
    {!error && !boxes.length && <div className="box-panel">No boxes to print yet. <Link className="box-manage-link" href="/library/boxes?new=1">Make a box</Link></div>}
    {pages.map((page, i) => <section className="box-print-sheet" key={i}>{page.map((box) => <Label key={box.id} box={box} format={format} />)}</section>)}
  </div>;
}

export default function BoxPrintPage() {
  return <Suspense fallback={null}><BoxPrint /></Suspense>;
}
