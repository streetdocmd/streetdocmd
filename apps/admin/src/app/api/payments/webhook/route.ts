import { NextRequest, NextResponse } from "next/server";
import { createHmac } from "crypto";
import { createAdminSupabase } from "@/lib/supabase-server";

// Single source of truth for payment confirmation. Client-side /verify
// endpoints are read-only status checks — only this webhook, verified via
// Paystack's HMAC signature, is allowed to mark a booking or prescription
// order as paid.
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signature = req.headers.get("x-paystack-signature") ?? "";

    if (!process.env.PAYSTACK_SECRET_KEY) {
      console.error("[payments/webhook] PAYSTACK_SECRET_KEY is not configured — cannot verify signature");
      return NextResponse.json({ error: "Webhook is not configured" }, { status: 500 });
    }

    const expected = createHmac("sha512", process.env.PAYSTACK_SECRET_KEY)
      .update(rawBody)
      .digest("hex");

    if (signature !== expected) {
      console.warn("[payments/webhook] signature mismatch — rejecting");
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }

    let event: any;
    try {
      event = JSON.parse(rawBody);
    } catch {
      console.error("[payments/webhook] malformed JSON payload");
      return NextResponse.json({ error: "Malformed payload" }, { status: 400 });
    }

    // Provider payouts (api/withdrawals/[id]/approve): the transfer reference
    // is the withdrawal id. A failed or reversed transfer returns the amount
    // to the wallet automatically (migration 081).
    if (["transfer.success", "transfer.failed", "transfer.reversed"].includes(event.event)) {
      await settleTransfer(createAdminSupabase(), event.event, event.data ?? {});
      return NextResponse.json({ received: true });
    }

    if (event.event !== "charge.success") return NextResponse.json({ received: true });

    const { amount, metadata } = event.data as { amount: number; metadata?: Record<string, unknown> };
    const paidNaira = amount / 100;
    const admin = createAdminSupabase();
    const charge: Charge = {
      reference: String((event.data as any).reference ?? ""),
      amount: paidNaira,
      email: (event.data as any).customer?.email ?? null,
    };

    if (metadata?.type === "prescription_order" && metadata.order_id) {
      await confirmPrescriptionOrder(admin, String(metadata.order_id), charge);
    } else if (metadata?.type === "investigation_order" && Array.isArray(metadata.order_ids) && metadata.order_ids.length > 1) {
      await confirmSplitInvestigationOrder(admin, (metadata.order_ids as unknown[]).map(String), charge);
    } else if (metadata?.type === "investigation_order" && metadata.order_id) {
      await confirmInvestigationOrder(admin, String(metadata.order_id), charge);
    } else if (metadata?.booking_id) {
      await confirmBooking(admin, String(metadata.booking_id), charge);
    } else {
      console.warn("[payments/webhook] charge.success with unrecognized metadata shape", metadata);
      await flag(admin, charge, "unknown", null, null, "Payment didn't say what it was for");
    }

    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("[payments/webhook] unhandled error", err);
    return NextResponse.json({ error: "Internal error processing webhook" }, { status: 500 });
  }
}

async function settleTransfer(admin: ReturnType<typeof createAdminSupabase>, kind: string, data: any) {
  const reference = String(data.reference ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(reference)) return; // not one of our payouts
  const { data: w } = await admin.from("withdrawals").select("id, status, amount").eq("id", reference).maybeSingle();
  if (!w) return;
  if (Math.round(Number(w.amount) * 100) !== Number(data.amount)) {
    console.warn(`[payments/webhook] transfer amount mismatch for withdrawal ${w.id}: ${data.amount} kobo`);
    return;
  }
  if (kind === "transfer.success") {
    if (w.status !== "approved") return; // already settled
    await admin.from("withdrawals")
      .update({ status: "processed", processed_at: new Date().toISOString(), paystack_transfer_code: data.transfer_code ?? null })
      .eq("id", w.id).eq("status", "approved");
    return;
  }
  // failed, or reversed (a reversal can follow a success)
  if (w.status !== "approved" && w.status !== "processed") return;
  await admin.from("withdrawals")
    .update({ status: "failed", failure_reason: data.reason ?? (kind === "transfer.reversed" ? "Reversed by the bank" : "Transfer failed") })
    .eq("id", w.id);
}

type Admin = ReturnType<typeof createAdminSupabase>;
type Charge = { reference: string; amount: number; email: string | null };
type Kind = "booking" | "prescription_order" | "investigation_order" | "unknown";

const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const STATUS_WORDS: Record<string, string> = {
  expired: "expired", cancelled: "cancelled", provider_declined: "declined by the provider",
};

/**
 * A charge went through but we couldn't apply it, so the patient needs a
 * refund (migration 085). Recorded once per Paystack reference; admins are
 * alerted and it's listed on the Finance page until someone deals with it.
 */
async function flag(admin: Admin, charge: Charge, kind: Kind, recordId: string | null, patientId: string | null, reason: string) {
  console.warn(`[payments/webhook] ${kind} ${recordId ?? "?"}: ${reason} (${charge.reference}, ${naira(charge.amount)})`);
  if (!charge.reference) return;
  const { error } = await admin.rpc("record_payment_exception", {
    p_reference: charge.reference, p_amount: charge.amount, p_kind: kind, p_record: recordId,
    p_patient: patientId, p_email: charge.email, p_reason: reason,
  });
  if (error) console.error("[payments/webhook] failed to record payment exception", error);
}

/** Why an already-settled booking or order can't take this charge, or null for a repeat of the charge that paid it. */
function lateReason(status: string, paidRef: string | null, ref: string, alreadyPaid: boolean, what: string) {
  if (paidRef && paidRef === ref) return null; // Paystack sent the same charge again
  if (alreadyPaid) {
    return paidRef
      ? `Paid a second time for a ${what} that was already paid`
      : `Paid again for a ${what} that was already paid. Check it isn't the original payment before refunding`;
  }
  return `Paid after the ${what} was ${STATUS_WORDS[status] ?? status.replace(/_/g, " ")}`;
}

async function confirmBooking(admin: Admin, bookingId: string, charge: Charge) {
  const { data: booking, error: fetchError } = await admin
    .from("bookings")
    .select("*") // fee, status and (after migration 056) service_charge
    .eq("id", bookingId)
    .maybeSingle();

  if (fetchError) {
    console.error(`[payments/webhook] failed to look up booking ${bookingId}`, fetchError);
    return;
  }
  if (!booking) {
    await flag(admin, charge, "booking", null, null, "Paid for a visit we can't find");
    return;
  }

  // Not awaiting payment: either Paystack repeating the charge that paid it
  // (ignore), or money for a booking that has moved on (refund it)
  if (booking.status !== "pending_payment") {
    const reason = lateReason(booking.status, booking.payment_reference, charge.reference,
      ["successful", "paid"].includes(booking.payment_status), "visit");
    if (reason) await flag(admin, charge, "booking", booking.id, booking.patient_id, reason);
    return;
  }

  // Patients pay the fee plus the service charge (migration 056; 0 for older bookings)
  const expected = Number(booking.fee) + Number(booking.service_charge ?? 0);
  if (charge.amount !== expected) {
    // Not confirmed: the booking stays unpaid and the charge is refunded
    await flag(admin, charge, "booking", booking.id, booking.patient_id,
      `Paid ${naira(charge.amount)} for a visit that costs ${naira(expected)}`);
    return;
  }

  // Guarded by status = 'pending_payment': this is the compare-and-swap that
  // prevents a race with a concurrent duplicate delivery, and is what fires
  // the bookings_initial_dispatch trigger (AFTER UPDATE ... WHEN status -> paid).
  const { data: updated, error: updateError } = await admin
    .from("bookings")
    .update({ status: "paid", payment_status: "successful", payment_reference: charge.reference || null })
    .eq("id", bookingId)
    .eq("status", "pending_payment")
    .select("id");

  if (updateError) {
    console.error(`[payments/webhook] failed to mark booking ${bookingId} as paid`, updateError);
  } else if (!updated?.length) {
    // Something else settled it a moment ago: same check as above
    const { data: now } = await admin.from("bookings").select("status, payment_status, payment_reference").eq("id", bookingId).maybeSingle();
    const reason = now && lateReason(now.status, now.payment_reference, charge.reference, ["successful", "paid"].includes(now.payment_status), "visit");
    if (reason) await flag(admin, charge, "booking", bookingId, booking.patient_id, reason);
  }
}

async function confirmPrescriptionOrder(admin: Admin, orderId: string, charge: Charge) {
  const { data: order, error: fetchError } = await admin
    .from("prescription_orders")
    .select("total_amount, status, payment_status, payment_reference, patient_id")
    .eq("id", orderId)
    .maybeSingle();

  if (fetchError) {
    console.error(`[payments/webhook] failed to look up prescription order ${orderId}`, fetchError);
    return;
  }
  if (!order) {
    await flag(admin, charge, "prescription_order", null, null, "Paid for a pharmacy order we can't find");
    return;
  }
  if (order.status !== "pending_payment") {
    const reason = lateReason(order.status, order.payment_reference, charge.reference, order.payment_status === "paid", "pharmacy order");
    if (reason) await flag(admin, charge, "prescription_order", orderId, order.patient_id, reason);
    return;
  }
  if (charge.amount !== Number(order.total_amount)) {
    await flag(admin, charge, "prescription_order", orderId, order.patient_id,
      `Paid ${naira(charge.amount)} for a pharmacy order that costs ${naira(Number(order.total_amount))}`);
    return;
  }

  const { data: updated, error: updateError } = await admin
    .from("prescription_orders")
    .update({ status: "confirmed", payment_status: "paid", payment_reference: charge.reference || null })
    .eq("id", orderId)
    .eq("status", "pending_payment")
    .select("id");

  if (updateError) {
    console.error(`[payments/webhook] failed to confirm prescription order ${orderId}`, updateError);
  } else if (!updated?.length) {
    const { data: now } = await admin.from("prescription_orders").select("status, payment_status, payment_reference").eq("id", orderId).maybeSingle();
    const reason = now && lateReason(now.status, now.payment_reference, charge.reference, now.payment_status === "paid", "pharmacy order");
    if (reason) await flag(admin, charge, "prescription_order", orderId, order.patient_id, reason);
  }
}

// Lab tests (migration 067). investigation_confirm_payment() is idempotent:
// a repeated webhook for a paid order does nothing, and only an amount equal
// to the order total confirms it. It then asks the lab chosen at checkout.
// Anything it can't apply is recorded for a refund.
async function confirmInvestigationOrder(admin: Admin, orderId: string, charge: Charge, amount = charge.amount) {
  const { data, error } = await admin.rpc("investigation_confirm_payment", {
    p_order: orderId, p_amount: amount, p_reference: charge.reference,
  });
  if (error) {
    console.error(`[payments/webhook] failed to confirm investigation order ${orderId}`, error);
    return;
  }
  if (data === "ok") return;

  const { data: order } = await admin.from("investigation_orders")
    .select("status, payment_reference, patient_id, total_amount").eq("id", orderId).maybeSingle();
  let reason: string | null;
  if (data === "not_found" || !order) reason = "Paid for a lab order we can't find";
  else if (data === "already_paid") reason = lateReason(order.status, order.payment_reference, charge.reference, true, "lab order");
  else if (data === "amount_mismatch") reason = `Paid ${naira(charge.amount)} for a lab order that costs ${naira(Number(order.total_amount ?? 0))}`;
  else reason = lateReason(String(data).replace(/^bad_state:/, ""), order.payment_reference, charge.reference, false, "lab order");
  if (reason) await flag(admin, charge, "investigation_order", order ? orderId : null, order?.patient_id ?? null, reason);
}

// One payment for an order split between labs (migration 073). Each part is
// confirmed for its own total, but only when the amount paid is exactly the
// sum of the parts; otherwise nothing is confirmed and the charge is recorded
// for a refund against the first part.
async function confirmSplitInvestigationOrder(admin: Admin, orderIds: string[], charge: Charge) {
  const { data: parts } = await admin.from("investigation_orders").select("id, total_amount").in("id", orderIds);
  const sum = (parts ?? []).reduce((a, p: any) => a + Number(p.total_amount ?? 0), 0);
  if ((parts ?? []).length !== orderIds.length || Math.round(sum * 100) !== Math.round(charge.amount * 100)) {
    await confirmInvestigationOrder(admin, orderIds[0], charge);
    return;
  }
  for (const p of parts as any[]) await confirmInvestigationOrder(admin, p.id, charge, Number(p.total_amount));
}
