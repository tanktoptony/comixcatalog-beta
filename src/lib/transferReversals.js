export class TransferReversalError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = "TransferReversalError";
    this.code = "TRANSFER_REVERSAL_FAILED";
  }
}

function resultOrThrow(result) {
  if (result?.error) throw result.error;
  return result?.data;
}

export async function reverseTransferForCause({
  db,
  stripe,
  order,
  causeKind,
  causeId,
  notifyAdmin = async () => {},
}) {
  if (!order?.id || !causeKind || !causeId) return null;
  const prepared = resultOrThrow(await db.rpc("mkt_prepare_transfer_reversal", {
    p_order: order.id,
    p_cause_kind: causeKind,
    p_cause_id: String(causeId),
  }));
  if (!prepared || prepared.status === "succeeded") return prepared;
  if (prepared.status === "failed" && prepared.next_retry_at && new Date(prepared.next_retry_at).getTime() > Date.now()) {
    throw new TransferReversalError("A transfer reversal is waiting for its next retry.");
  }
  if (!prepared.amount_cents) {
    return resultOrThrow(await db.rpc("mkt_complete_transfer_reversal", {
      p_reversal: prepared.id,
      p_stripe_reversal_id: null,
    }));
  }

  try {
    if (!prepared.transfer_id) throw new Error("Stripe transfer is missing");
    const reversal = await stripe.transfers.createReversal(prepared.transfer_id, {
      amount: prepared.amount_cents,
      metadata: {
        order_id: order.id,
        cause_kind: causeKind,
        cause_id: String(causeId),
      },
    }, {
      idempotencyKey: `transfer-reversal-${order.id}-${causeKind}-${causeId}-${prepared.amount_cents}`,
    });
    return resultOrThrow(await db.rpc("mkt_complete_transfer_reversal", {
      p_reversal: prepared.id,
      p_stripe_reversal_id: reversal.id,
    }));
  } catch (error) {
    await db.rpc("mkt_fail_transfer_reversal", {
      p_reversal: prepared.id,
      p_error: String(error?.message || error),
    });
    await notifyAdmin(`Marketplace transfer reversal failed for order ${order.id}: ${error?.message || error}. Review /admin/orders/${order.id}`);
    throw new TransferReversalError("The buyer was refunded, but the seller transfer reversal needs support review.", { cause: error });
  }
}
