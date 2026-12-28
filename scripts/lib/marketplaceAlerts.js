// Stuck-payment alerts for the marketplace sweep.
//
// Each sweep run looks for money that should have moved and didn't: Stripe
// webhook events never processed, refunds stuck or failed, failed transfer
// reversals (money a seller owes back), completed orders whose payout is
// overdue, paid orders with no charge on file, and checkouts that never
// expired. It emails REPORTS_NOTIFY_EMAIL about anything that became stuck
// since the previous successful sweep run (GitHub's run history is the
// state, so there is no table and no repeat email), and once a day, on the
// first run of a new UTC day, lists everything still stuck.

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
export const EVENT_GRACE_MS = 30 * MINUTE;
export const REFUND_GRACE_MS = HOUR;
export const REVERSAL_PENDING_GRACE_MS = HOUR;
export const PAYOUT_GRACE_MS = 24 * HOUR;
export const CHARGE_GRACE_MS = HOUR;
export const CHECKOUT_GRACE_MS = HOUR;

const time = (value) => (value ? new Date(value).getTime() : NaN);
const dollars = (cents) => `$${(Number(cents || 0) / 100).toFixed(2)}`;
const orderLink = (id) => `https://www.comixcatalog.com/admin/orders/${id}`;

// Pure: turns rows into stuck items. `stuckAt` is when the item crossed its
// threshold, which decides whether it is new since the last run.
export function stuckItems({ events = [], refunds = [], reversals = [], payoutsDue = [], orders = [] }, now = Date.now()) {
  const items = [];
  for (const e of events) {
    const stuckAt = time(e.received_at) + EVENT_GRACE_MS;
    if (e.processed_at || !(stuckAt <= now)) continue;
    items.push({
      key: `event:${e.id}`,
      stuckAt,
      text: `Stripe event ${e.type} (${e.id}) was received ${new Date(time(e.received_at)).toISOString()} and never processed${e.last_error ? `: ${e.last_error}` : ""}.`,
    });
  }
  for (const r of refunds) {
    if (r.status === "failed") {
      items.push({ key: `refund:${r.id}`, stuckAt: time(r.updated_at || r.created_at), text: `A ${dollars(r.amount_cents)} refund failed on order ${r.order_id}: ${orderLink(r.order_id)}` });
    } else if (r.status === "pending" && time(r.created_at) + REFUND_GRACE_MS <= now) {
      items.push({ key: `refund:${r.id}`, stuckAt: time(r.created_at) + REFUND_GRACE_MS, text: `A ${dollars(r.amount_cents)} refund has been pending over an hour on order ${r.order_id}: ${orderLink(r.order_id)}` });
    }
  }
  for (const v of reversals) {
    if (v.status === "failed") {
      items.push({
        key: `reversal:${v.id}`,
        stuckAt: time(v.last_attempt_at || v.updated_at || v.created_at),
        text: `Taking back ${dollars(v.amount_cents)} from the seller failed on order ${v.order_id} (try ${v.attempts || 1}${v.error ? `: ${v.error}` : ""}). The sweep retries it: ${orderLink(v.order_id)}`,
      });
    } else if (v.status === "pending" && time(v.created_at) + REVERSAL_PENDING_GRACE_MS <= now) {
      items.push({ key: `reversal:${v.id}`, stuckAt: time(v.created_at) + REVERSAL_PENDING_GRACE_MS, text: `Taking back ${dollars(v.amount_cents)} from the seller has been pending over an hour on order ${v.order_id}: ${orderLink(v.order_id)}` });
    }
  }
  for (const o of payoutsDue) {
    const stuckAt = time(o.completed_at) + PAYOUT_GRACE_MS;
    if (!(stuckAt <= now)) continue;
    items.push({ key: `payout:${o.id}`, stuckAt, text: `Order ${o.id} was completed ${new Date(time(o.completed_at)).toISOString()} and the seller still hasn't been paid: ${orderLink(o.id)}` });
  }
  for (const o of orders) {
    if (["paid", "shipped", "delivered", "completed"].includes(o.status) && !o.stripe_charge_id && time(o.paid_at) + CHARGE_GRACE_MS <= now) {
      items.push({ key: `charge:${o.id}`, stuckAt: time(o.paid_at) + CHARGE_GRACE_MS, text: `Order ${o.id} is ${o.status} but has no Stripe charge on file, so the seller can't be paid: ${orderLink(o.id)}` });
    }
    if (["created", "awaiting_payment"].includes(o.status) && time(o.checkout_expires_at) + CHECKOUT_GRACE_MS <= now) {
      items.push({ key: `checkout:${o.id}`, stuckAt: time(o.checkout_expires_at) + CHECKOUT_GRACE_MS, text: `Order ${o.id} is still waiting for payment an hour after its checkout expired, so its book stays reserved: ${orderLink(o.id)}` });
    }
  }
  return items.sort((a, b) => a.stuckAt - b.stuckAt);
}

// Pure: what to email this run. New = stuck since the previous successful
// run started. Daily = this is the first run of a UTC day.
export function alertPlan(items, { previousRunAt, now = Date.now() }) {
  if (!Number.isFinite(previousRunAt)) return { fresh: [], still: [], daily: false };
  const fresh = items.filter((item) => item.stuckAt > previousRunAt);
  const daily = new Date(previousRunAt).toISOString().slice(0, 10) !== new Date(now).toISOString().slice(0, 10);
  const freshKeys = new Set(fresh.map((item) => item.key));
  const still = daily ? items.filter((item) => !freshKeys.has(item.key)) : [];
  return { fresh, still, daily };
}

export function alertMessage({ fresh, still }) {
  if (!fresh.length && !still.length) return null;
  const lines = [];
  if (fresh.length) lines.push("New since the last check:", ...fresh.map((item) => `- ${item.text}`));
  if (still.length) lines.push(...(fresh.length ? [""] : []), "Still stuck (daily reminder):", ...still.map((item) => `- ${item.text}`));
  const count = fresh.length + still.length;
  return {
    subject: `Marketplace: ${count} payment${count === 1 ? "" : "s"} need${count === 1 ? "s" : ""} a look`,
    text: lines.join("\n"),
  };
}

async function rows(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function loadStuckData(db) {
  const { data: livemode, error } = await db.rpc("mkt_checkout_livemode");
  if (error) throw error;
  const [events, refunds, reversals, payoutsDue, orders] = await Promise.all([
    rows(db.from("stripe_events").select("id,type,livemode,received_at,processed_at,last_error").is("processed_at", null).eq("livemode", livemode).limit(200)),
    rows(db.from("order_refunds").select("id,order_id,amount_cents,status,created_at,updated_at").in("status", ["pending", "failed"]).limit(200)),
    rows(db.from("order_transfer_reversals").select("id,order_id,amount_cents,status,error,attempts,created_at,updated_at,last_attempt_at").in("status", ["pending", "failed"]).limit(200)),
    rows(db.rpc("mkt_payout_due", { p_limit: 200 })),
    rows(db.from("orders").select("id,status,paid_at,checkout_expires_at,stripe_charge_id")
      .eq("livemode", livemode)
      .or("and(status.in.(paid,shipped,delivered,completed),stripe_charge_id.is.null),status.in.(created,awaiting_payment)")
      .limit(500)),
  ]);
  return { events, refunds, reversals, payoutsDue, orders };
}

// Start time of the previous successful run of this workflow, or NaN.
export async function previousSuccessfulRunAt({ fetchImpl = fetch, repo, token, currentRunId, workflow = "marketplace-sweep.yml" }) {
  if (!repo || !token) return NaN;
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?status=success&per_page=5`;
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (!response.ok) throw new Error(`GitHub runs request failed: HTTP ${response.status}`);
  const runs = (await response.json()).workflow_runs || [];
  const previous = runs.find((run) => String(run.id) !== String(currentRunId));
  return previous ? time(previous.run_started_at || previous.created_at) : NaN;
}

export async function runStuckPaymentAlerts({ db, notifyAdmin, env = process.env, fetchImpl = fetch, now = Date.now(), apply, log = console.log }) {
  const items = stuckItems(await loadStuckData(db), now);
  const previousRunAt = await previousSuccessfulRunAt({ fetchImpl, repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN, currentRunId: env.GITHUB_RUN_ID });
  const plan = alertPlan(items, { previousRunAt, now });
  const message = alertMessage(plan);
  log(`Stuck payments: ${items.length} stuck, ${plan.fresh.length} new, ${plan.still.length} in the daily reminder${Number.isFinite(previousRunAt) ? "" : " (no run history, nothing sent)"}.`);
  for (const item of items) log(`  ${item.text}`);
  if (message && apply) await notifyAdmin(message.text, message.subject);
  return { stuck: items.length, sent: Boolean(message && apply) };
}
