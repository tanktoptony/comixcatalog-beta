import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { getMarketplaceStripe } from "@/lib/marketplaceStripe";
import { notifyAdmin } from "@/lib/marketplaceNotify";
import { sendOrderEmails } from "@/lib/orderEmails";
import { refundOrder } from "@/lib/orderRefunds";
import { orderError, partyOrder } from "@/lib/orderRoute";
import { getServiceClient } from "@/lib/supabase/service";
import { validateReturnLabel } from "@/lib/returnLabel";

export const runtime = "nodejs";

async function freshOrder(db, id) {
  const { data, error } = await db.from("orders").select("*").eq("id", id).single();
  if (error) throw error;
  return data;
}

async function latestRefund(db, id) {
  const { data, error } = await db.from("order_refunds")
    .select("stripe_refund_id")
    .eq("order_id", id)
    .not("stripe_refund_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.stripe_refund_id || null;
}

export async function POST(req, { params }) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getServiceClient();
  try {
    const order = await partyOrder(db, id, user.id);
    if (!order) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const isMultipart = req.headers.get("content-type")?.toLowerCase().includes("multipart/form-data");
    const body = isMultipart ? await req.formData() : await req.json().catch(() => null);
    if (body?.get?.("action") === "authorize") {
      if (order.seller_id !== user.id) return NextResponse.json({ error: "Not found" }, { status: 404 });
      const file = body.get("label");
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : null;
      const label = file && validateReturnLabel({ type: file.type, size: file.size, bytes });
      if (!label) return NextResponse.json({ error: "Upload a PDF, PNG, or JPEG return label no larger than 4 MB." }, { status: 400 });
      const { data: openReturn, error: returnError } = await db.from("order_returns").select("id,status").eq("order_id", id).eq("status", "return_requested").order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (returnError) throw returnError;
      if (!openReturn) return NextResponse.json({ error: "Return is not awaiting authorization." }, { status: 409 });
      const path = `${id}/${openReturn.id}.${label.extension}`;
      const { error: uploadError } = await db.storage.from("return-labels").upload(path, bytes, { contentType: label.type, upsert: false });
      if (uploadError) throw uploadError;
      const carrier = String(body.get("carrier") || "");
      const trackingNumber = String(body.get("tracking_number") || "").trim();
      const { data, error } = await db.rpc("order_authorize_return", {
        p_order: id,
        p_seller: user.id,
        p_label_path: path,
        p_carrier: carrier,
        p_tracking_number: trackingNumber,
      });
      if (error) {
        await db.storage.from("return-labels").remove([path]);
        throw error;
      }
      const updated = await freshOrder(db, id);
      await sendOrderEmails(db, { ...updated, return_record: data }, "return_authorized", { recipientRoles: ["buyer"] });
      return NextResponse.json({ return_record: data });
    }
    if (body?.action === "ship") {
      if (order.buyer_id !== user.id) return NextResponse.json({ error: "Not found" }, { status: 404 });
      const { data, error } = await db.rpc("order_ship_return", {
        p_order: id,
        p_buyer: user.id,
      });
      if (error) throw error;
      const updated = await freshOrder(db, id);
      await sendOrderEmails(db, { ...updated, return_record: data }, "return_shipped", { recipientRoles: ["seller"] });
      return NextResponse.json({ return_record: data });
    }
    if (body?.action === "receive") {
      if (order.seller_id !== user.id) return NextResponse.json({ error: "Not found" }, { status: 404 });
      const { data: received, error: receiveError } = await db.rpc("order_receive_return", { p_order: id, p_seller: user.id });
      if (receiveError) throw receiveError;
      const current = await freshOrder(db, id);
      const amountCents = current.total_cents - current.refunded_cents;
      if (amountCents > 0) {
        await refundOrder({
          db,
          stripe: getMarketplaceStripe(),
          order: current,
          amountCents,
          reason: "Not-as-described return received",
          actorId: null,
          actorRole: "system",
          notifyAdmin,
        });
        const stripeRefundId = await latestRefund(db, id);
        await db.rpc("order_resolve_dispute", {
          p_admin: null,
          p_order: id,
          p_outcome: "buyer",
          p_note: "Return received and refund issued",
          p_refund_cents: amountCents,
          p_stripe_refund_id: stripeRefundId,
        });
      }
      const updated = await freshOrder(db, id);
      await sendOrderEmails(db, { ...updated, return_record: { ...received, status: "refunded" } }, "return_refunded", { recipientRoles: ["buyer"] });
      return NextResponse.json({ status: updated.status });
    }
    return NextResponse.json({ error: "Unknown return action." }, { status: 400 });
  } catch (error) {
    console.error("POST order return failed:", error);
    return orderError(error, error?.code === "TRANSFER_REVERSAL_FAILED" ? error.message : "Could not update the return.");
  }
}
