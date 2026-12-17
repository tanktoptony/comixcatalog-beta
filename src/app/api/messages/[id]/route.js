import { NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/authServer";
import { getServiceClient } from "@/lib/supabase/service";
import { findOffPlatformPaymentTerms } from "@/lib/messageContent";
import { canEditMessage, editedBody, MESSAGE_EDIT_WINDOW_MS } from "@/lib/messageEdit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MESSAGE_COLUMNS = "id, sender_id, recipient_id, order_id, gcd_issue_id, collection_id, is_system, body, read_at, created_at, edited_at";

function jsonError(error, status) {
  return NextResponse.json({ error }, { status });
}

// PATCH /api/messages/<id> { body }: the sender fixes a message within 15
// minutes (src/lib/messageEdit.js). Same length and payment-term checks as
// sending; never across a block; never in an order thread.
export async function PATCH(req, context) {
  const user = await getAuthedUser(req);
  if (!user) return jsonError("Unauthorized", 401);
  const { id } = await context.params;
  if (!UUID.test(String(id || ""))) return jsonError("Message not found.", 404);

  let payload;
  try {
    payload = await req.json();
  } catch {
    return jsonError("Invalid request body.", 400);
  }

  try {
    const supabase = getServiceClient();
    const { data: message, error: readError } = await supabase
      .from("messages")
      .select(MESSAGE_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (readError) {
      // 42703: edited_at isn't there yet (migration 0125 not applied).
      if (readError.code === "42703") return jsonError("Editing isn't available yet.", 503);
      throw new Error(`message read failed: ${readError.message}`);
    }
    if (!message || message.sender_id !== user.id) return jsonError("Message not found.", 404);
    if (!canEditMessage(message, user.id)) {
      return jsonError(message.order_id ? "Order messages can't be edited." : "Messages can only be edited for 15 minutes.", 403);
    }

    const next = editedBody(payload?.body, message.body);
    if (next.error) return jsonError(next.error, 400);

    const { count: blockCount, error: blockError } = await supabase
      .from("user_blocks")
      .select("blocker_id", { count: "exact", head: true })
      .or(
        `and(blocker_id.eq.${user.id},blocked_id.eq.${message.recipient_id}),` +
          `and(blocker_id.eq.${message.recipient_id},blocked_id.eq.${user.id})`
      );
    if (blockError) throw new Error(`block lookup failed: ${blockError.message}`);
    if ((blockCount ?? 0) > 0) return jsonError("You can't message this member.", 403);

    // The window is checked again in the write, so a request that started
    // at minute 14:59 can't land at minute 16.
    const cutoff = new Date(Date.now() - MESSAGE_EDIT_WINDOW_MS).toISOString();
    const { data: saved, error: updateError } = await supabase
      .from("messages")
      .update({ body: next.body, edited_at: new Date().toISOString() })
      .eq("id", id)
      .eq("sender_id", user.id)
      .is("order_id", null)
      .eq("is_system", false)
      .gte("created_at", cutoff)
      .select(MESSAGE_COLUMNS)
      .maybeSingle();
    if (updateError) throw new Error(`message edit failed: ${updateError.message}`);
    if (!saved) return jsonError("Messages can only be edited for 15 minutes.", 403);

    // An edit can't slip payment terms past the warning a new message gets.
    const terms = findOffPlatformPaymentTerms(next.body);
    if (terms.length > 0) {
      const { error: flagError } = await supabase
        .from("message_flags")
        .upsert({ message_id: saved.id, kind: "offplatform_payment", terms }, { onConflict: "message_id,kind" });
      if (flagError) console.error("message payment warning flag failed:", flagError);
    }

    return NextResponse.json({ ...saved, warning: terms.length > 0 });
  } catch (error) {
    console.error("PATCH /api/messages/[id] failed:", error);
    return jsonError("Could not save your edit.", 500);
  }
}
