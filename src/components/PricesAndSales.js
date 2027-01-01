"use client";

// "Prices and sales" on the library's For sale tab (Dec 2026). Two tools:
//   Run a sale: a percent off for a set time (a couple of weeks, Black
//     Friday), on every priced book or a picked few, announced to followers
//     and wantlisters. Prices drop when it starts and come back when it
//     ends (migration 0126, /api/sales).
//   Change prices: one rule over many books (lower or raise by a percent,
//     a percent of guide, one price for all, shipping for all), previewed
//     before it saves (/api/listings/bulk-price).
// Rules live in src/lib/sellerSales.js.

import { useEffect, useState } from "react";
import { authedFetch } from "@/lib/apiClient";
import { trackEvent } from "@/lib/analytics";
import { SALE_NAMES, SALE_PERCENTS, bulkPricePlan, saleHeadline, salePriceCents, shortDate } from "@/lib/sellerSales";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { canUseSellerTools } from "@/lib/collectorPlus";
import styles from "./PricesAndSales.module.css";

const money = (cents) => (cents == null ? "" : `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const DAY = 86400000;

function dateInput(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
// A picked end date means the end of that day, the seller's time.
const endOfDay = (value) => (value ? new Date(`${value}T23:59:00`) : null);
const startOfDay = (value) => (value ? new Date(`${value}T00:00:00`) : null);

function BookPicker({ entries, picked, setPicked, disabledReason }) {
  const [q, setQ] = useState("");
  const shown = entries.filter((e) => !q || `${e.title} ${e.issue}`.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  return (
    <div className={styles.picker}>
      <div className={styles.pickerBar}>
        <input type="search" placeholder="Find a book" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a book" />
        <button type="button" onClick={() => setPicked(new Set(shown.filter((e) => !disabledReason?.(e)).map((e) => e.id)))}>Select all</button>
        <button type="button" onClick={() => setPicked(new Set())}>Clear</button>
        <span>{picked.size} picked</span>
      </div>
      <ul>
        {shown.map((e) => {
          const reason = disabledReason?.(e);
          return (
            <li key={e.id} className={reason ? styles.off : ""}>
              <label>
                <input type="checkbox" checked={picked.has(e.id)} disabled={Boolean(reason)} onChange={() => toggle(e.id)} />
                <span className={styles.bookName}>{e.title}{e.issue ? ` #${e.issue}` : ""}</span>
                <span className={styles.bookPrice}>{reason ?? (e.price_cents != null ? money(e.price_cents) : "No price")}</span>
              </label>
            </li>
          );
        })}
        {!shown.length && <li className={styles.off}>No books match.</li>}
      </ul>
    </div>
  );
}

function Preview({ rows, total }) {
  if (!rows.length) return null;
  return (
    <div className={styles.preview}>
      <ul>
        {rows.slice(0, 5).map((r) => (
          <li key={r.id}>
            <span className={styles.bookName}>{r.title}{r.issue ? ` #${r.issue}` : ""}</span>
            <span><s>{money(r.before)}</s> <b>{money(r.after)}</b></span>
          </li>
        ))}
      </ul>
      {rows.length > 5 && <p>and {rows.length - 5} more</p>}
      {total && <p className={styles.total}>{total}</p>}
    </div>
  );
}

function SaleForm({ entries, onDone, onCancel }) {
  const priced = entries.filter((e) => e.price_cents != null);
  const [name, setName] = useState("");
  const [percent, setPercent] = useState(20);
  const [startLater, setStartLater] = useState(false);
  const [today] = useState(() => dateInput(Date.now()));
  const [startDate, setStartDate] = useState(() => dateInput(Date.now() + DAY));
  const [endDate, setEndDate] = useState(() => dateInput(Date.now() + 14 * DAY));
  const [which, setWhich] = useState("all");
  const [picked, setPicked] = useState(() => new Set());
  const [announce, setAnnounce] = useState(true);
  const [state, setState] = useState({ busy: false, error: "" });

  const chosen = which === "all" ? priced : priced.filter((e) => picked.has(e.id));
  const rows = chosen.map((e) => ({ ...e, before: e.price_cents, after: salePriceCents(e.price_cents, percent) }));
  const before = rows.reduce((t, r) => t + r.before, 0);
  const after = rows.reduce((t, r) => t + r.after, 0);

  async function submit(event) {
    event.preventDefault();
    setState({ busy: true, error: "" });
    try {
      const res = await authedFetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          percentOff: Number(percent),
          startsAt: startLater ? startOfDay(startDate)?.toISOString() : null,
          endsAt: endOfDay(endDate)?.toISOString(),
          listingIds: which === "all" ? null : [...picked],
          announce,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Couldn't start your sale.");
      trackEvent("seller_sale_created", { percent: Number(percent), books: rows.length, scheduled: startLater });
      onDone(json.sale);
    } catch (err) {
      setState({ busy: false, error: err.message });
    }
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <label className={styles.field}>
        <span>Sale name</span>
        <input value={name} maxLength={60} placeholder="Black Friday sale" onChange={(e) => setName(e.target.value)} required />
      </label>
      <div className={styles.chips} aria-label="Name ideas">
        {SALE_NAMES.map((n) => (
          <button key={n} type="button" className={name === n ? styles.on : ""} onClick={() => setName(n)}>{n}</button>
        ))}
      </div>

      <div className={styles.field}>
        <span>Discount</span>
        <div className={styles.chips}>
          {SALE_PERCENTS.map((p) => (
            <button key={p} type="button" className={Number(percent) === p ? styles.on : ""} onClick={() => setPercent(p)}>{p}% off</button>
          ))}
          <label className={styles.inline}>
            <input type="number" min={5} max={90} step={1} value={percent} onChange={(e) => setPercent(e.target.value)} aria-label="Percent off" />%
          </label>
        </div>
      </div>

      <div className={styles.row}>
        <div className={styles.field}>
          <span>Starts</span>
          <div className={styles.chips}>
            <button type="button" className={!startLater ? styles.on : ""} onClick={() => setStartLater(false)}>Now</button>
            <button type="button" className={startLater ? styles.on : ""} onClick={() => setStartLater(true)}>On a date</button>
            {startLater && <input type="date" value={startDate} min={today} onChange={(e) => setStartDate(e.target.value)} aria-label="Start date" />}
          </div>
        </div>
        <label className={styles.field}>
          <span>Ends (end of the day)</span>
          <input type="date" value={endDate} min={today} onChange={(e) => setEndDate(e.target.value)} required />
        </label>
      </div>

      <div className={styles.field}>
        <span>Books</span>
        <div className={styles.chips}>
          <button type="button" className={which === "all" ? styles.on : ""} onClick={() => setWhich("all")}>All {priced.length} priced books</button>
          <button type="button" className={which === "pick" ? styles.on : ""} onClick={() => setWhich("pick")}>Pick books</button>
        </div>
      </div>
      {which === "pick" && <BookPicker entries={entries} picked={picked} setPicked={setPicked} disabledReason={(e) => (e.price_cents == null ? "Needs a price" : null)} />}

      <label className={styles.check}>
        <input type="checkbox" checked={announce} onChange={(e) => setAnnounce(e.target.checked)} />
        <span>Tell my followers and anyone with one of these books on their wantlist when the sale starts</span>
      </label>

      <Preview
        rows={rows}
        total={rows.length ? `${rows.length} book${rows.length === 1 ? "" : "s"}: ${money(before)} now, ${money(after)} during the sale. Prices go back on their own when it ends.` : ""}
      />
      {state.error && <p className={styles.error} role="alert">{state.error}</p>}
      <div className={styles.actions}>
        <button type="submit" className={styles.primary} disabled={state.busy || !rows.length || !name.trim()}>
          {state.busy ? "Starting…" : startLater ? "Schedule sale" : "Start sale"}
        </button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

const PRICE_MODES = [
  { value: "lower", label: "Lower prices by", unit: "%" },
  { value: "raise", label: "Raise prices by", unit: "%" },
  { value: "guide", label: "Price at this % of guide", unit: "%" },
  { value: "price", label: "Same price for all", unit: "$" },
  { value: "none", label: "Keep prices", unit: "" },
];

function PriceForm({ entries, onDone, onCancel }) {
  const [mode, setMode] = useState("lower");
  const [value, setValue] = useState("10");
  const [shipping, setShipping] = useState("");
  const [which, setWhich] = useState("all");
  const [picked, setPicked] = useState(() => new Set());
  const [state, setState] = useState({ busy: false, error: "", done: "" });

  const inSale = (e) => (e.sale_id ? "In your sale" : null);
  const chosen = (which === "all" ? entries : entries.filter((e) => picked.has(e.id))).filter((e) => !inSale(e));
  const rule = mode === "none" ? { shipping }
    : mode === "lower" ? { mode: "percent", value: -Number(value), shipping }
      : mode === "raise" ? { mode: "percent", value: Number(value), shipping }
        : { mode, value, shipping };
  const plan = bulkPricePlan(chosen, rule);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const rows = (plan.changes ?? []).filter((c) => c.price_cents != null).map((c) => {
    const e = byId.get(c.id);
    return { ...e, before: e.price_cents, after: c.price_cents };
  });
  const shippingOnly = (plan.changes ?? []).length - rows.length;
  const saleCount = (which === "all" ? entries : entries.filter((e) => picked.has(e.id))).filter(inSale).length;
  const unit = PRICE_MODES.find((m) => m.value === mode)?.unit;

  async function submit(event) {
    event.preventDefault();
    if (!plan.changes?.length) return;
    setState({ busy: true, error: "", done: "" });
    try {
      const res = await authedFetch("/api/listings/bulk-price", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ changes: plan.changes }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Couldn't save your prices.");
      trackEvent("bulk_price_saved", { mode, books: json.saved });
      onDone(`${json.saved} book${json.saved === 1 ? "" : "s"} updated.`);
    } catch (err) {
      setState({ busy: false, error: err.message, done: "" });
    }
  }

  const skippedNote = (plan.skipped ?? []).length
    ? `${plan.skipped.length} skipped (${[...new Set(plan.skipped.map((s) => s.reason))].join(", ")}).`
    : "";

  return (
    <form className={styles.form} onSubmit={submit}>
      <div className={styles.row}>
        <label className={styles.field}>
          <span>Change</span>
          <select value={mode} onChange={(e) => { setMode(e.target.value); setValue(e.target.value === "guide" ? "90" : e.target.value === "price" ? "" : "10"); }}>
            {PRICE_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
        {mode !== "none" && (
          <label className={styles.field}>
            <span>{unit === "$" ? "Price" : "Percent"}</span>
            <span className={styles.inline}>
              {unit === "$" && "$"}
              <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder={unit === "$" ? "25" : "10"} />
              {unit === "%" && "%"}
            </span>
          </label>
        )}
        <label className={styles.field}>
          <span>Shipping for all (optional)</span>
          <span className={styles.inline}>$<input inputMode="decimal" value={shipping} onChange={(e) => setShipping(e.target.value)} placeholder="Leave as is" /></span>
        </label>
      </div>
      {mode === "guide" && <p className={styles.hint}>Uses each book&apos;s value at its grade, the one shown in your library. Books with no value are skipped.</p>}

      <div className={styles.field}>
        <span>Books</span>
        <div className={styles.chips}>
          <button type="button" className={which === "all" ? styles.on : ""} onClick={() => setWhich("all")}>All {entries.length} listed books</button>
          <button type="button" className={which === "pick" ? styles.on : ""} onClick={() => setWhich("pick")}>Pick books</button>
        </div>
      </div>
      {which === "pick" && <BookPicker entries={entries} picked={picked} setPicked={setPicked} disabledReason={inSale} />}
      {saleCount > 0 && <p className={styles.hint}>{saleCount} book{saleCount === 1 ? " is" : "s are"} in your sale and keep the sale price until it ends.</p>}

      {plan.error ? <p className={styles.error}>{plan.error}</p> : (
        <Preview
          rows={rows}
          total={[
            rows.length ? `${rows.length} new price${rows.length === 1 ? "" : "s"}.` : "",
            shippingOnly > 0 ? `${shippingOnly} shipping change${shippingOnly === 1 ? "" : "s"} only.` : "",
            skippedNote,
          ].filter(Boolean).join(" ")}
        />
      )}
      {!plan.error && !plan.changes?.length && <p className={styles.hint}>Nothing would change. {skippedNote}</p>}
      {state.error && <p className={styles.error} role="alert">{state.error}</p>}
      <div className={styles.actions}>
        <button type="submit" className={styles.primary} disabled={state.busy || Boolean(plan.error) || !plan.changes?.length}>
          {state.busy ? "Saving…" : `Save ${plan.changes?.length || ""} change${plan.changes?.length === 1 ? "" : "s"}`}
        </button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export default function PricesAndSales({ entries, onChanged }) {
  const { hasSupporterPerks, profileLoading } = useAuth();
  // Collector+ once memberships are on sale; the routes check it too.
  // While the profile loads, show the tools rather than flash a lock.
  const toolsOpen = profileLoading || canUseSellerTools(hasSupporterPerks);
  const [open, setOpen] = useState(null); // null | "sale" | "price"
  const [sale, setSale] = useState(null);
  const [salesReady, setSalesReady] = useState(false);
  const [notice, setNotice] = useState("");
  const [ending, setEnding] = useState(false);

  useEffect(() => {
    let cancelled = false;
    authedFetch("/api/sales")
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        // 503 = migration 0126 not applied: the sale tool stays hidden.
        if (res.ok) {
          setSale(json.open ?? null);
          setSalesReady(true);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  async function endSale() {
    if (!sale) return;
    const live = sale.status === "live";
    if (!window.confirm(live ? `End ${sale.name} now? Prices go back to what they were.` : `Call off ${sale.name}?`)) return;
    setEnding(true);
    try {
      const res = await authedFetch(`/api/sales/${sale.id}`, { method: "DELETE" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Couldn't end your sale.");
      setSale(null);
      setNotice(live ? "Sale ended. Your prices are back." : "Sale called off.");
      onChanged?.();
    } catch (err) {
      setNotice(err.message);
    } finally {
      setEnding(false);
    }
  }

  if (!entries.length) return null;

  return (
    <section className={styles.panel} aria-label="Prices and sales">
      <div className={styles.head}>
        <h2>Prices and sales</h2>
        {sale ? (
          <div className={styles.saleBanner}>
            <span className={styles.tag}>{sale.status === "live" ? "On sale" : "Scheduled"}</span>
            <span>
              {saleHeadline(sale)}
              {sale.status === "live" && sale.listing_count ? ` · ${sale.listing_count} book${sale.listing_count === 1 ? "" : "s"}` : ""}
              {sale.status === "scheduled" ? ` · starts ${shortDate(sale.starts_at)}` : ""}
              {sale.announced_at ? " · followers told" : ""}
            </span>
            <button type="button" onClick={endSale} disabled={ending}>{ending ? "Ending…" : sale.status === "live" ? "End sale" : "Call off"}</button>
          </div>
        ) : (
          toolsOpen && salesReady && <button type="button" className={open === "sale" ? styles.on : ""} onClick={() => setOpen(open === "sale" ? null : "sale")}>Run a sale</button>
        )}
        {toolsOpen && <button type="button" className={open === "price" ? styles.on : ""} onClick={() => setOpen(open === "price" ? null : "price")}>Change prices</button>}
      </div>
      {!toolsOpen && (
        <p className={styles.notice}>
          Run a sale and reprice many books in one go with Collector+. <Link href="/upgrade">See Collector+</Link>
        </p>
      )}
      {notice && <p className={styles.notice} role="status">{notice} <button type="button" aria-label="Dismiss" onClick={() => setNotice("")}>×</button></p>}
      {toolsOpen && open === "sale" && !sale && (
        <SaleForm
          entries={entries}
          onCancel={() => setOpen(null)}
          onDone={(created) => {
            setSale(created?.status === "scheduled" || created?.status === "live" ? created : null);
            setOpen(null);
            setNotice(created?.status === "live"
              ? `${created.name} is on: ${created.listing_count} book${created.listing_count === 1 ? "" : "s"} marked down.${created.announce ? " Your followers and wantlisters will hear about it." : ""}`
              : `${created?.name} is set to start ${shortDate(created?.starts_at)}.`);
            onChanged?.();
          }}
        />
      )}
      {toolsOpen && open === "price" && (
        <PriceForm
          entries={entries}
          onCancel={() => setOpen(null)}
          onDone={(message) => {
            setOpen(null);
            setNotice(message);
            onChanged?.();
          }}
        />
      )}
    </section>
  );
}
