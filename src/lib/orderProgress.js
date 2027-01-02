// The step tracker and "what happens next" line on an order page. Pure, so
// the rules (feedback opens when the order completes, three days after
// delivery) are tested once and the page only draws them.

import { FEE_CONFIG } from "./orders.js";

const DAY = 86400000;
const STEPS = [
  ["paid", "Paid", "paid_at"],
  ["shipped", "Shipped", "shipped_at"],
  ["delivered", "Delivered", "delivered_at"],
  ["completed", "Complete", "completed_at"],
];
const ORDER = STEPS.map(([key]) => key);

const shortDate = (value) => new Date(value).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

// When a delivered order completes and feedback opens.
export function completesAt(order) {
  if (order?.completed_at) return order.completed_at;
  if (!order?.delivered_at) return null;
  return new Date(new Date(order.delivered_at).getTime() + FEE_CONFIG.complete_after_delivery_days * DAY).toISOString();
}

export function orderProgress(order) {
  const status = order?.status;
  const reached = ORDER.indexOf(status);
  const steps = STEPS.map(([key, label, field], index) => ({
    key,
    label,
    at: order?.[field] ?? null,
    done: reached >= index,
    current: reached === index,
  }));
  const other = order?.role === "buyer" ? `@${order.seller_username}` : `@${order?.buyer_username}`;
  const seller = order?.role === "seller";
  const opens = completesAt(order);
  let next = null;
  if (status === "paid") {
    next = seller
      ? `Ship by ${shortDate(order.ship_by_at)}, then mark it shipped here.`
      : `${other} ships by ${shortDate(order.ship_by_at)}. We'll email you when it's on the way.`;
  } else if (status === "shipped") {
    next = seller
      ? `On its way. ${other} confirms delivery when it arrives.`
      : "On its way. Confirm delivery here once it arrives and it's as described.";
  } else if (status === "delivered") {
    next = `Delivered. The order completes ${shortDate(opens)}, and then you can rate each other.${seller ? " Your payout is scheduled once it completes." : ""}`;
  } else if (status === "completed") {
    next = order.feedback?.can_leave ? `Complete. Tell other collectors how it went with ${other}.` : "Complete.";
  }
  const stopped = ["cancelled", "refunded", "disputed", "expired"].includes(status);
  return { steps: stopped ? null : steps, next, feedbackOpensAt: status === "delivered" ? opens : null };
}
