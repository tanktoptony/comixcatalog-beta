import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { parseYear } from "@/lib/years";
import { PDFDocument, rgb, StandardFonts, PageSizes } from "pdf-lib";
import sharp from "sharp";
import { coverPriceForYear } from "@/lib/valuation";
import { getMarketValuesBulk } from "@/lib/marketValue";
import { getAuthedUser } from "@/lib/authServer";
import { OWNED_STATUSES } from "@/lib/collectionStatus";
import { resolveCovers } from "@/lib/catalog/covers";
import { pdfGradeLabel } from "@/lib/pdfGrade";
import { compareExportItems, fetchInChunks } from "@/lib/exportData";
import { fetchAllPages } from "@/lib/supabase/fetchAllPages";
import { issueNumberText } from "@/lib/issueNumberLabel";
import { loadCollectorPlus } from "@/lib/collectorPlusServer";
import { canExportPdf, COLLECTOR_PLUS_REFUSALS } from "@/lib/collectorPlus";

export const maxDuration = 300;

// Cover thumbnails in the report render at IMG_W=38pt (~50px at 96dpi).
// Resizing to 96px wide leaves useful zoom headroom without making large
// collection reports balloon from embedded full-resolution cover files.
const COVER_RESIZE_WIDTH = 96;
const COVER_CONCURRENCY = 16;
const COVER_BUDGET_MS = 120_000;

const NAVY   = rgb(0.043, 0.118, 0.420);
const GOLD   = rgb(0.957, 0.816, 0.247);
const WHITE  = rgb(1, 1, 1);
const OFF    = rgb(0.97, 0.97, 0.99);
const DGRAY  = rgb(0.18, 0.18, 0.18);
const MGRAY  = rgb(0.55, 0.55, 0.55);
const LGRAY  = rgb(0.88, 0.88, 0.90);
const PGRAY  = rgb(0.92, 0.92, 0.94);

// pdf-lib's StandardFonts (Helvetica family) use WinAnsi encoding, which is
// roughly Latin-1 - anything outside it (smart quotes, em-dashes, ellipsis
// characters, accented letters in some publisher names, the U+FFFD replacement
// glyph from upstream decoding errors) throws "WinAnsi cannot encode" at draw
// time and crashes the whole PDF. Rather than bundle a Unicode font (would
// add ~300KB and complicate the bundle), we map common typography chars to
// ASCII equivalents, then strip anything still outside Latin-1.
function pdfSafe(text) {
  if (text == null) return "";
  let s = String(text);
  // Common typographic substitutions - preserve meaning, drop encoding
  s = s
    .replace(/[‘’‚‛]/g, "'")  // single quotes / primes
    .replace(/[“”„‟]/g, '"')  // double quotes
    .replace(/[–-―]/g, "-")        // en/em/horizontal dash
    .replace(/…/g, "...")                       // ellipsis
    .replace(/ /g, " ")                         // non-breaking space
    .replace(/[•‣◦]/g, "*")         // bullet variants
    .replace(/·/g, "-")                         // middle dot
    .replace(/[�]/g, "?")                       // replacement char
    .replace(/®/g, "(R)")                       // registered
    .replace(/™/g, "(TM)")                      // trademark
    .replace(/©/g, "(C)");                      // copyright
  // Anything still outside Latin-1 (CJK, emoji, exotic Unicode) → "?"
  // We'd rather render a placeholder than crash the whole report.
  s = s.replace(/[^\x00-\xFF]/g, "?");
  return s;
}

async function fetchImageBytes(url, timeoutMs = 5000) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
    if (!res.ok) return null;
    const raw = Buffer.from(await res.arrayBuffer());

    // Resize + re-encode as JPEG. sharp handles the input format detection
    // (PNG, JPEG, WebP, HEIC) so we no longer need to track isPng - the
    // output is always JPEG, which pdf-lib embeds via embedJpg().
    // q=80 is a sweet spot for thumbnails: visually clean, ~5-10KB per cover.
    try {
      // rotate() first: phone photos are stored sideways with an EXIF
      // orientation flag that browsers honor and the re-encode would drop,
      // so members' own photos came out on their side in the report.
      const resized = await sharp(raw)
        .rotate()
        .resize({ width: COVER_RESIZE_WIDTH, withoutEnlargement: true })
        .jpeg({ quality: 70, mozjpeg: true })
        .toBuffer();
      return { bytes: new Uint8Array(resized), isPng: false };
    } catch (sharpErr) {
      // sharp can't handle this image (corrupt, unsupported format, etc).
      // Fall back to the raw bytes - embed will either work at original
      // size or fail gracefully inside the per-row try/catch downstream.
      console.warn("Cover resize failed, embedding raw:", url, sharpErr?.message);
      const ct = res.headers.get("content-type") || "";
      const isPng = ct.includes("png") || url.toLowerCase().endsWith(".png");
      return { bytes: new Uint8Array(raw), isPng };
    }
  } catch {
    return null;
  }
}

function wrapText(text, font, size, maxWidth) {
  const words = pdfSafe(text).split(" ");
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function truncate(text, font, size, maxWidth) {
  let s = pdfSafe(text);
  if (font.widthOfTextAtSize(s, size) <= maxWidth) return s;
  // Use "..." not "…" - even though we sanitize, this keeps the truncation
  // marker visually identical pre/post sanitize.
  while (s.length > 0 && font.widthOfTextAtSize(s + "...", size) > maxWidth) {
    s = s.slice(0, -1);
  }
  return s + "...";
}

function gradeColor(g) {
  if (g == null) return MGRAY;
  if (g >= 9.6) return GOLD;
  if (g >= 9.0) return rgb(0.18, 0.75, 0.40);
  if (g >= 7.0) return rgb(0.20, 0.48, 0.88);
  if (g >= 4.0) return rgb(0.88, 0.50, 0.12);
  return rgb(0.78, 0.18, 0.18);
}

export async function POST(req) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const user_id = authedUser.id;

    const supabase = getServiceClient();
    // Collector+ (once memberships are on sale): supporters, and accounts
    // created before sales opened, keep the report.
    const membership = await loadCollectorPlus(supabase, authedUser);
    if (!canExportPdf(membership)) {
      return NextResponse.json({ error: COLLECTOR_PLUS_REFUSALS.pdf, upgrade: true }, { status: 403 });
    }
    const requestStart = Date.now();
    const phases = {};
    let phaseStart = Date.now();
    const mark = (name) => { phases[name] = Date.now() - phaseStart; phaseStart = Date.now(); };

    const [{ data: profile }, collRows] = await Promise.all([
      supabase.from("profiles").select("username").eq("id", user_id).single(),
      fetchAllPages(() => supabase
        .from("user_collections")
        .select("id, comic_id, gcd_issue_id, condition, grade_numeric, slab_company, slab_cert_number, notes, purchase_price, market_value, user_cover_url, variant_label, copy_number")
        .eq("user_id", user_id)
        .in("status", OWNED_STATUSES), "id"),
    ]);
    if (!collRows?.length) {
      return NextResponse.json({ error: "No owned comics in collection" }, { status: 404 });
    }

    const username = profile?.username || "Collector";
    const comicMeta = {};

    // ── Local comics ──
    const localIds = collRows.filter((r) => r.comic_id).map((r) => r.comic_id);
    if (localIds.length > 0) {
      const comics = await fetchInChunks([...new Set(localIds)], (ids) => supabase
        .from("comics")
        .select("id, series_title, publisher, issue_number, release_year, comic_covers(image_path, is_primary)")
        .in("id", ids), "id");

      for (const c of comics || []) {
        const path = c.comic_covers?.find((x) => x.is_primary)?.image_path ?? null;
        comicMeta[`comic:${c.id}`] = {
          title: c.series_title ?? "Untitled",
          issueNumber: c.issue_number ?? "",
          publisher: c.publisher || "Unknown",
          year: c.release_year ?? null,
          seriesYear: null,
          coverUrl: path
            ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/comic-covers/${path}`
            : null,
        };
      }
    }

    // ── GCD issues ──
    const gcdIds = collRows.filter((r) => r.gcd_issue_id).map((r) => r.gcd_issue_id);
    if (gcdIds.length > 0) {
      const issues = await fetchInChunks([...new Set(gcdIds)], (ids) => supabase
        .from("gcd_issues")
        .select("gcd_id, issue_number, publication_date, series_gcd_id, title")
        .in("gcd_id", ids), "gcd_id");

      const seriesGcdIds = [...new Set((issues || []).map((i) => i.series_gcd_id).filter(Boolean))];
      const seriesRows = await fetchInChunks(seriesGcdIds, (ids) => supabase
          .from("series")
          .select("gcd_id, title, year_start_cached, year_end_cached, resolved_publisher_cached, publisher:publisher_id(id, name)")
          .in("gcd_id", ids), "gcd_id");

      const seriesMap = {};
      for (const s of seriesRows || []) seriesMap[s.gcd_id] = s;

      const gcdWithMeta = (issues || []).map((issue) => {
        const series = seriesMap[issue.series_gcd_id];
        return {
          gcd_id: issue.gcd_id,
          series_gcd_id: issue.series_gcd_id ?? null,
          issueNumber: issue.issue_number ?? "",
          seriesTitle: series?.title ?? issue.title ?? "Untitled",
          publisher: series?.resolved_publisher_cached || series?.publisher?.name || null,
          year: parseYear(issue.publication_date),
          seriesYearStart: series?.year_start_cached ?? null,
          seriesYearEnd: series?.year_end_cached ?? null,
        };
      });

      // Resolve canonical covers.
      // The shared resolver applies the catalog's matching tiers and volume safeguards.
      const resolvedCovers = await resolveCovers(supabase, gcdWithMeta.map((item) => ({
        gcd_issue_id: item.gcd_id,
        series_gcd_id: item.series_gcd_id,
        series_title: item.seriesTitle,
        issue_number: item.issueNumber,
        year: item.year,
        series_year_start: item.seriesYearStart,
        series_year_end: item.seriesYearEnd,
        publisher: item.publisher,
      })));
      const canonicalCoverBase = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/canonical-covers/`;

      for (const item of gcdWithMeta) {
        const storagePath = resolvedCovers.get(item.gcd_id)?.storage_path ?? null;
        comicMeta[`gcd:${item.gcd_id}`] = {
          title: item.seriesTitle,
          issueNumber: item.issueNumber,
          publisher: item.publisher ?? "Unknown",
          year: item.year,
          seriesYear: item.seriesYearStart,
          coverUrl: storagePath ? `${canonicalCoverBase}${storagePath}` : null,
        };
      }
    }

    // ── Pre-resolve auto valuations for everything with a gcd_issue_id ──
    // Same fallback chain as the library page (getMarketValue):
    //   1. user-entered market_value (override) - handled below
    //   2. market_comps median (sold-comp / asking-price from eBay)
    //   3. era-based cover-price floor - handled below
    // We pass each issue's grade signal so the median bucket is right.
    mark("catalog");
    const marketValueMap = await getMarketValuesBulk({
      supabase,
      items: collRows
        .filter((r) => r.gcd_issue_id != null)
        .map((r) => ({
          collection_id: r.id,
          gcd_issue_id: r.gcd_issue_id,
          grade_numeric: r.grade_numeric,
          slab_company: r.slab_company,
          condition: r.condition,
          release_year:
            comicMeta[`gcd:${r.gcd_issue_id}`]?.year ?? null,
        })),
    });

    // ── Assemble sorted items ──
    // effective_market_value priority: user override > market_comps median >
    // cover-price floor. Every issue ends up with *some* number so PDF totals
    // mirror the library page's collection-value stat.
    const items = collRows
      .map((row) => {
        const key = row.gcd_issue_id != null ? `gcd:${row.gcd_issue_id}` : `comic:${row.comic_id}`;
        const meta = comicMeta[key] ?? {};
        const userOverride = row.market_value != null && !Number.isNaN(Number(row.market_value))
          ? Number(row.market_value)
          : null;
        const mv = marketValueMap.get(row.id);
        // getMarketValue already applied the cover-price fallback when no
        // comps cleared minSamples - so mv.value carries either the comp
        // median (source="market-comp") or the cover floor (source="cover-price").
        const autoValue = mv?.value != null ? Number(mv.value) : null;
        const effective = userOverride != null
          ? userOverride
          : (autoValue != null ? autoValue : coverPriceForYear(meta.year));
        let value_source;
        if (userOverride != null) value_source = "user";
        else if (mv?.source === "pricecharting") value_source = "pricecharting";
        else if (mv?.source === "market-comp") {
          value_source = mv.comp_source === "ebay-listed" ? "ebay-listed" : "ebay-sold";
        } else if (effective != null) value_source = "cover-price";
        else value_source = null;
        return {
          ...row,
          title: meta.title ?? "Untitled",
          issueNumber: meta.issueNumber ?? "",
          publisher: meta.publisher ?? "Unknown",
          year: meta.year ?? null,
          seriesYear: meta.seriesYear ?? null,
          coverUrl: row.user_cover_url || meta.coverUrl || null,
          effective_market_value: effective,
          value_source,
        };
      })
      .sort(compareExportItems);

    // Bound parallel image work and stop starting covers at the report-wide
    // deadline. Unfetched covers use the same gray placeholder as failures.
    mark("values");
    const imgCache = {};
    const coverUrls = [...new Set(items.map((i) => i.coverUrl).filter(Boolean))];
    // Covers get up to two minutes, but never past 200s into the request, so
    // a very large collection still renders inside maxDuration (300s).
    const coverDeadline = Math.min(Date.now() + COVER_BUDGET_MS, requestStart + 200_000);
    let coverIndex = 0;
    async function coverWorker() {
      while (coverIndex < coverUrls.length && Date.now() < coverDeadline) {
        const url = coverUrls[coverIndex++];
        const remaining = coverDeadline - Date.now();
        const data = await fetchImageBytes(url, Math.min(5000, remaining));
        if (data) imgCache[url] = data;
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(COVER_CONCURRENCY, coverUrls.length) }, coverWorker)
    );

    mark("covers");
    // ── Build PDF ──
    const doc = await PDFDocument.create();
    const bold   = await doc.embedFont(StandardFonts.HelveticaBold);
    const reg    = await doc.embedFont(StandardFonts.Helvetica);
    const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

    const [W, H] = PageSizes.Letter;
    const MARGIN = 36;

    // ── Cover page ──
    const cover = doc.addPage(PageSizes.Letter);
    cover.drawRectangle({ x: 0, y: 0, width: W, height: H, color: NAVY });
    cover.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: GOLD });

    cover.drawText("COMIXCATALOG", { x: MARGIN + 18, y: H - 130, size: 44, font: bold, color: GOLD });
    cover.drawText("Collection Appraisal Report", { x: MARGIN + 18, y: H - 162, size: 18, font: reg, color: WHITE });
    cover.drawRectangle({ x: MARGIN + 18, y: H - 178, width: W - (MARGIN + 18) * 2, height: 2, color: GOLD });

    function sumColumn(rows, col) {
      const valid = rows.filter(
        (r) => r[col] != null && !Number.isNaN(Number(r[col]))
      );
      const total = valid.reduce((acc, r) => acc + Number(r[col]), 0);
      return { total, count: valid.length };
    }
    function money(n) {
      return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    function buildFinancialField(label, col) {
      const { total, count } = sumColumn(items, col);
      const value = count > 0 ? money(total) : "Not recorded";
      const caption = count > 0 && count < items.length
        ? `Based on ${count} of ${items.length} books`
        : null;
      return [label, value, caption];
    }

    // Market-value field uses effective_market_value (user override → cover-
    // price floor). The displayed note makes clear that the result is an estimate.
    function buildMarketValueField() {
      const userCount = items.filter((i) => i.value_source === "user").length;
      const coverCount = items.filter((i) => i.value_source === "cover-price").length;
      const ebayAskingCount = items.filter((i) => i.value_source === "ebay-listed").length;
      const ebaySoldCount = items.filter((i) => i.value_source === "ebay-sold").length;
      const guideCount = items.filter((i) => i.value_source === "pricecharting").length;
      const total = items.reduce((sum, i) => sum + (Number(i.effective_market_value) || 0), 0);
      const anyValued = userCount + coverCount + ebayAskingCount + ebaySoldCount + guideCount > 0;
      const value = anyValued ? money(total) : "Not recorded";
      return [
        "Estimated value",
        value,
        guideCount > 0
          ? "Price data by PriceCharting (pricecharting.com) where listed. Not a professional appraisal."
          : "Estimated from recent comparable listings and cover prices. Not a professional appraisal.",
      ];
    }

    const reportDate = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
    const fields = [
      ["COLLECTOR", pdfSafe(username)],
      ["REPORT DATE", reportDate],
      ["TOTAL BOOKS", String(items.length)],
      buildFinancialField("TOTAL PAID", "purchase_price"),
      buildMarketValueField(),
    ];

    let fy = H - 220;
    for (const [label, value, caption] of fields) {
      cover.drawText(label, { x: MARGIN + 18, y: fy, size: 8, font: bold, color: GOLD, opacity: 0.75 });
      cover.drawText(value, { x: MARGIN + 18, y: fy - 18, size: 17, font: bold, color: WHITE });
      if (caption) {
        cover.drawText(caption, {
          x: MARGIN + 18, y: fy - 32, size: 7.5, font: italic, color: WHITE, opacity: 0.55,
        });
      }
      fy -= 48;
    }

    cover.drawRectangle({ x: MARGIN + 18, y: fy - 8, width: W - (MARGIN + 18) * 2, height: 1, color: GOLD, opacity: 0.3 });

    const disclaimer = "This report is generated for insurance and collection appraisal purposes only. Purchase-price totals reflect self-reported figures entered by the collector. Market-value totals combine self-reported values, PriceCharting guide values (pricecharting.com, built from sold listings, matched to each copy's recorded grade), eBay-derived comps, and an era-based cover-price floor estimate for issues without a user-entered value. eBay comps are current asking prices, not confirmed sold prices, unless individually noted otherwise - they typically skew high. Neither total constitutes a formal written appraisal.";
    const dLines = wrapText(disclaimer, reg, 8.5, W - (MARGIN + 18) * 2);
    let dy = fy - 28;
    for (const line of dLines) {
      cover.drawText(line, { x: MARGIN + 18, y: dy, size: 8.5, font: italic, color: WHITE, opacity: 0.45 });
      dy -= 13;
    }

    cover.drawText(`Generated by ComixCatalog  -  ${reportDate}`, {
      x: MARGIN + 18, y: 28, size: 8, font: reg, color: WHITE, opacity: 0.35,
    });

    // ── Table pages ──
    const HDR_H  = 28;
    const ROW_H  = 58;
    const IMG_W  = 38;
    const PAGE_CONTENT_TOP = H - 6 - HDR_H;  // bottom of header bar
    const PAGE_BOTTOM      = MARGIN;

    // Column x positions (0-indexed from left margin)
    // Total usable: 612 - 2*36 = 540
    const CX = {
      cover : MARGIN,
      // The thumbnail is inset 3pt and up to IMG_W wide, so the title starts
      // past MARGIN + 41 or the cover sits on its first letters.
      title : MARGIN + 46,
      issue : MARGIN + 166,
      pub   : MARGIN + 192,
      year  : MARGIN + 264,
      grade : MARGIN + 294,
      slab  : MARGIN + 336,
      cert  : MARGIN + 378,
      paid  : MARGIN + 428,
      value : MARGIN + 476,
    };
    const CW = {
      cover : 38,
      title : 120,
      issue : 26,
      pub   : 72,
      year  : 30,
      grade : 42,
      slab  : 42,
      cert  : 50,
      paid  : 48,
      value : W - MARGIN - 476 - 2,
    };

    let page = null;
    let pageY = 0;
    let tablePageNum = 0;

    function newTablePage() {
      tablePageNum++;
      page = doc.addPage(PageSizes.Letter);

      // White background
      page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: WHITE });

      // Gold top accent + navy header bar
      page.drawRectangle({ x: 0, y: H - 6,       width: W, height: 6,     color: GOLD });
      page.drawRectangle({ x: 0, y: H - 6 - HDR_H, width: W, height: HDR_H, color: NAVY });

      // Column headers
      const headers = [
        ["", CX.cover],
        ["TITLE", CX.title],
        ["#", CX.issue],
        ["PUBLISHER", CX.pub],
        ["YEAR", CX.year],
        ["GRADE", CX.grade],
        ["SLAB", CX.slab],
        ["CERT #", CX.cert],
        ["PAID", CX.paid],
        ["Est. value", CX.value],
      ];
      for (const [txt, x] of headers) {
        if (txt) {
          page.drawText(txt, {
            x: x + 2, y: H - 6 - HDR_H + 9,
            size: 7, font: bold, color: GOLD,
          });
        }
      }

      // Page number (written at bottom)
      page.drawText(`Page ${tablePageNum}`, {
        x: W / 2 - 16, y: 14,
        size: 8, font: reg, color: MGRAY,
      });

      pageY = PAGE_CONTENT_TOP;
    }

    newTablePage();

    for (const item of items) {
      if (pageY - ROW_H < PAGE_BOTTOM) {
        newTablePage();
      }

      const rowTop    = pageY;
      const rowBottom = pageY - ROW_H;

      // Row background (alternating)
      const rowBg = (tablePageNum + Math.floor((PAGE_CONTENT_TOP - rowTop) / ROW_H)) % 2 === 0
        ? WHITE
        : OFF;
      page.drawRectangle({ x: 0, y: rowBottom, width: W, height: ROW_H, color: rowBg });
      // Bottom rule
      page.drawRectangle({ x: 0, y: rowBottom, width: W, height: 0.5, color: LGRAY });

      // ── Cover image ──
      const ip = 3;
      const imgX = CX.cover + ip;
      const imgY = rowBottom + ip;
      const imgH = ROW_H - ip * 2;
      const imgWmax = IMG_W;

      const imgData = item.coverUrl && imgCache[item.coverUrl];
      if (imgData) {
        try {
          const embedded = imgData.isPng
            ? await doc.embedPng(imgData.bytes)
            : await doc.embedJpg(imgData.bytes);
          const dims = embedded.scaleToFit(imgWmax, imgH);
          page.drawImage(embedded, {
            x: imgX + (imgWmax - dims.width) / 2,
            y: imgY + (imgH - dims.height) / 2,
            width: dims.width,
            height: dims.height,
          });
        } catch {
          page.drawRectangle({ x: imgX, y: imgY, width: imgWmax, height: imgH, color: PGRAY });
        }
      } else {
        page.drawRectangle({ x: imgX, y: imgY, width: imgWmax, height: imgH, color: PGRAY });
      }

      // Row text vertical center
      const ty = rowBottom + ROW_H / 2 - 3;
      const ts = 7.5;

      // Include the volume year so repeated series names are unambiguous.
      // A variant uses the lower line; otherwise the title may wrap there.
      const displayTitle = item.seriesYear ? `${item.title} (${item.seriesYear})` : item.title;
      const titleLines = wrapText(displayTitle, bold, ts, CW.title - 4);
      const hasVariant = Boolean(item.variant_label);
      const shownTitleLines = titleLines.slice(0, hasVariant ? 1 : 2);
      if (titleLines.length > shownTitleLines.length && shownTitleLines.length > 0) {
        const last = shownTitleLines.length - 1;
        shownTitleLines[last] = truncate(`${shownTitleLines[last]}...`, bold, ts, CW.title - 4);
      }
      const titleStartY = hasVariant || shownTitleLines.length > 1 ? ty + 9 : ty + 4;
      shownTitleLines.forEach((line, index) => {
        page.drawText(truncate(line, bold, ts, CW.title - 4), {
          x: CX.title + 2, y: titleStartY - index * 10, size: ts, font: bold, color: DGRAY,
        });
      });
      if (hasVariant) {
        page.drawText(truncate(item.variant_label, reg, 6.5, CW.title - 4), {
          x: CX.title + 2, y: ty - 2, size: 6.5, font: reg, color: MGRAY,
        });
      }
      // Issue
      if (item.issueNumber) {
        page.drawText(truncate(issueNumberText(item.issueNumber), reg, ts, CW.issue - 2), {
          x: CX.issue, y: ty + 4, size: ts, font: reg, color: DGRAY,
        });
      }
      // Publisher
      page.drawText(truncate(item.publisher || "-", reg, ts, CW.pub - 4), {
        x: CX.pub, y: ty + 4, size: ts, font: reg, color: DGRAY,
      });
      // Year - em-dash placeholder swapped for ASCII so we don't depend on
      // pdfSafe() reaching this path (this drawText is not wrapped in truncate).
      page.drawText(item.year ? String(item.year) : "-", {
        x: CX.year, y: ty + 4, size: ts, font: reg, color: DGRAY,
      });

      // Grade badge
      const gradeLabel = pdfGradeLabel(item);
      const gradeSize = bold.widthOfTextAtSize(gradeLabel, ts) + 10 > CW.grade - 2
        ? 6
        : ts;
      let gc = MGRAY;
      if (item.grade_numeric != null) {
        gc = gradeColor(item.grade_numeric);
      }
      const glW = Math.max(bold.widthOfTextAtSize(gradeLabel, gradeSize) + 10, 20);
      page.drawRectangle({
        x: CX.grade, y: ty, width: glW, height: 13,
        color: gc, opacity: 0.12,
        borderColor: gc, borderWidth: 0.8, borderOpacity: 0.7,
      });
      page.drawText(gradeLabel, {
        x: CX.grade + 5, y: ty + 3, size: gradeSize, font: bold, color: gc,
      });

      // Slab
      page.drawText(truncate(item.slab_company || "-", reg, ts, CW.slab - 4), {
        x: CX.slab, y: ty + 4, size: ts, font: reg, color: DGRAY,
      });

      // Cert
      page.drawText(truncate(item.slab_cert_number || "-", reg, ts, CW.cert - 4), {
        x: CX.cert, y: ty + 4, size: ts, font: reg, color: DGRAY,
      });

      // Paid
      const paidLabel = item.purchase_price != null && !Number.isNaN(Number(item.purchase_price))
        ? money(Number(item.purchase_price))
        : "-";
      page.drawText(truncate(paidLabel, reg, ts, CW.paid - 4), {
        x: CX.paid, y: ty + 4, size: ts, font: reg, color: DGRAY,
      });

      // Market value - uses effective_market_value (user override → cover-
      // price floor). Cover-price and eBay-asking rows draw in italic to
      // visually distinguish unconfirmed estimates from solid values
      // (collector-entered, a PriceCharting guide value, or a real eBay
      // sold comp); those stay bold.
      const valueLabel = item.effective_market_value != null
        ? money(Number(item.effective_market_value))
        : "-";
      const valueHasNumber = valueLabel !== "-";
      const isEstimate = valueHasNumber && (item.value_source === "cover-price" || item.value_source === "ebay-listed");
      page.drawText(truncate(valueLabel, isEstimate ? italic : bold, ts, CW.value - 4), {
        x: CX.value, y: ty + 4, size: ts,
        font: isEstimate ? italic : bold,
        color: valueHasNumber ? (isEstimate ? MGRAY : NAVY) : MGRAY,
      });

      pageY -= ROW_H;
    }

    // ── Totals row ──
    const TOTALS_H = 36;
    if (pageY - TOTALS_H < PAGE_BOTTOM) {
      newTablePage();
    }

    const totalsTop    = pageY;
    const totalsBottom = pageY - TOTALS_H;

    // Thicker separator above totals
    page.drawRectangle({
      x: MARGIN, y: totalsTop - 1, width: W - MARGIN * 2, height: 1.2, color: NAVY,
    });
    page.drawRectangle({
      x: 0, y: totalsBottom, width: W, height: TOTALS_H, color: OFF,
    });

    const tRowY = totalsBottom + TOTALS_H / 2 - 3;
    const totalPaidAll    = sumColumn(items, "purchase_price").total;
    const totalValueAll   = items.reduce(
      (sum, i) => sum + (Number(i.effective_market_value) || 0),
      0
    );

    page.drawText("TOTAL", {
      x: CX.cert, y: tRowY + 4, size: 8.5, font: bold, color: NAVY,
    });
    page.drawText(money(totalPaidAll), {
      x: CX.paid, y: tRowY + 4, size: 8.5, font: bold, color: NAVY,
    });
    page.drawText(money(totalValueAll), {
      x: CX.value, y: tRowY + 4, size: 9, font: bold, color: NAVY,
    });

    pageY -= TOTALS_H;

    // ── Return PDF ──
    const bytes = await doc.save();
    mark("render");
    // One line per export, so a slow or oversized report shows up in the logs.
    console.log("pdf export", JSON.stringify({ books: items.length, covers: Object.keys(imgCache).length, coverUrls: coverUrls.length, bytes: bytes.length, ms: phases }));
    const filename = `comixcatalog-collection-${new Date().toISOString().split("T")[0]}.pdf`;

    const chunkSize = 256 * 1024;
    const stream = new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          controller.enqueue(bytes.slice(offset, offset + chunkSize));
        }
        controller.close();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    // Surface the actual reason so failures don't all read "PDF generation
    // failed" with nothing actionable. The stack is logged server-side; the
    // short message reaches the client toast so the user knows whether to
    // retry, contact support, or report a bug.
    console.error("PDF export error:", {
      message: err?.message,
      name: err?.name,
      stack: err?.stack,
    });
    const detail = err?.message || (typeof err === "string" ? err : "Unknown error");
    return NextResponse.json(
      { error: `PDF generation failed: ${detail}` },
      { status: 500 }
    );
  }
}
