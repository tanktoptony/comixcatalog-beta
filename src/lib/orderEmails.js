import { resendBatch } from "./newsletter.js";
import { issueNumberSuffix } from "./issueNumberLabel.js";
import { socialFollowHtml, socialFollowText } from "./emailFooter.js";

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.comixcatalog.com").replace(/\/+$/, "");

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function title(order) {
  const first = order.items?.[0] || order;
  return `${first.series_title}${issueNumberSuffix(first.issue_number)}${order.items?.length > 1 ? ` and ${order.items.length - 1} more` : ""}`;
}

function shipSummary(order) {
  const address = order.ship_to?.address || order.ship_to || {};
  return [address.city, address.state].filter(Boolean).join(", ");
}

function returnDeadline(order) {
  return order.return_record?.return_deadline_at
    ? new Date(order.return_record.return_deadline_at).toLocaleDateString("en-US")
    : "within 7 days";
}

export function orderEmailTemplate(order, event, recipientRole) {
  const book = escapeHtml(title(order));
  const link = `${SITE_URL}/orders/${encodeURIComponent(order.id)}`;
  const tracking = escapeHtml(order.return_record?.tracking_number || order.tracking_number || "");
  const location = escapeHtml(shipSummary(order));
  const templates = {
    "paid:buyer": ["Order confirmed", `Your order for <strong>${book}</strong> is paid. The seller has the baton now.`],
    "paid:seller": [
      `You sold ${title(order)}`,
      `You sold <strong>${book}</strong>. Ship within 3 business days.${location ? ` Destination: ${location}.` : ""}`,
    ],
    "shipped:buyer": ["Your comic shipped", `<strong>${book}</strong> is on the move.${tracking ? ` Tracking: ${tracking}.` : ""}`],
    "shipping_late:seller": ["Shipment is late", `The seller shipment for <strong>${book}</strong> is past its ship-by date. Ship it now or review the order.`],
    "delivered:seller": ["Order delivered", `<strong>${book}</strong> was marked delivered. Nice and tidy.`],
    "completed:seller": ["Payout scheduled", `The order for <strong>${book}</strong> is complete. Established sellers are paid after completion; new sellers are paid after completion or 14 days from payment, whichever is later.`],
    "feedback_request:buyer": ["Leave feedback for your order", `Your order for <strong>${book}</strong> is complete. Share feedback about the seller.`],
    "feedback_request:seller": ["Leave feedback for your order", `Your order for <strong>${book}</strong> is complete. Share feedback about the buyer.`],
    "feedback_reminder:buyer": ["Reminder: leave order feedback", `It has been a week since <strong>${book}</strong> was completed. You can still leave feedback.`],
    "feedback_reminder:seller": ["Reminder: leave order feedback", `It has been a week since <strong>${book}</strong> was completed. You can still leave feedback.`],
    "refunded:buyer": ["Order refunded", `The order for <strong>${book}</strong> was refunded.`],
    "refunded:seller": ["Order refunded", `The order for <strong>${book}</strong> was refunded.`],
    "cancelled:buyer": ["Order cancelled", `The order for <strong>${book}</strong> was cancelled.`],
    "disputed:buyer": ["Dispute opened", `We received your dispute for <strong>${book}</strong>. An admin will review the order thread.`],
    "disputed:seller": ["Order dispute opened", `A dispute was opened for <strong>${book}</strong>. Please keep the order thread complete and factual.`],
    "dispute_resolved:buyer": ["Order dispute resolved", `The dispute for <strong>${book}</strong> was resolved. View the receipt for details.`],
    "dispute_resolved:seller": ["Order dispute resolved", `The dispute for <strong>${book}</strong> was resolved. View the receipt for details.`],
    "return_authorized:buyer": ["Return authorized", `The seller sent a prepaid return label for <strong>${book}</strong>. Download it from your order page, attach it, and ship the book by <strong>${escapeHtml(returnDeadline(order))}</strong>.`],
    "return_shipped:seller": ["Return shipped", `The buyer shipped the return for <strong>${book}</strong> with your label (${tracking || "tracking provided in the order"}). Confirm receipt when it arrives.`],
    "return_refunded:buyer": ["Return received and order refunded", `The return for <strong>${book}</strong> was received. Your refund has been issued.`],
    "return_overdue:buyer": ["Return deadline passed", `The return deadline for <strong>${book}</strong> passed. An admin will review the order.`],
    "return_overdue:seller": ["Return needs review", `The return for <strong>${book}</strong> needs admin review because the deadline or receipt window passed.`],
  };
  const selected = templates[`${event}:${recipientRole}`];
  if (!selected) return null;
  const [subject, body] = selected;
  return {
    subject,
    text: `${body.replace(/<[^>]+>/g, "")}\n\nView order: ${link}\n\n${socialFollowText()}`,
    html: `<div style="font-family:Arial,sans-serif;color:#222;line-height:1.5"><p>${body}</p><p><a href="${link}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:4px">View order</a></p><p style="font-size:12px;color:#666">Collector to collector, with ComixCatalog keeping the receipt.</p><p style="font-size:12px;color:#666">${socialFollowHtml()}</p></div>`,
  };
}

export async function sendOrderEmails(db, order, event, { send = resendBatch, recipientRoles = null } = {}) {
  const defaultRoles = event === "paid" || event === "refunded" || event === "feedback_request" || event === "feedback_reminder" || event === "disputed" || event === "dispute_resolved" || event === "return_overdue"
    ? ["buyer", "seller"]
    : event === "shipped" || event === "cancelled" || event === "return_authorized" || event === "return_refunded"
      ? ["buyer"]
      : event === "delivered" || event === "completed" || event === "return_shipped"
        ? ["seller"]
        : [];
  const roles = recipientRoles || defaultRoles;
  for (const role of roles) {
    if (event === "cancelled" && !order.checkout_expires_at) continue;
    const recipientId = order[`${role}_id`];
    const template = orderEmailTemplate(order, event, role);
    if (!recipientId || !template) continue;
    const { data: claimed, error: claimError } = await db.rpc("mkt_claim_order_email", {
      p_order: order.id,
      p_event: event,
      p_recipient: recipientId,
    });
    if (claimError) throw claimError;
    if (!claimed) continue;
    const { data, error } = await db.auth.admin.getUserById(recipientId);
    if (error) throw error;
    if (!data?.user?.email) continue;
    await send([{ to: data.user.email, ...template }]);
  }
}

export async function sendFeedbackRequestEmails(db, order, dependencies = {}) {
  return sendOrderEmails(db, order, "feedback_request", dependencies);
}
