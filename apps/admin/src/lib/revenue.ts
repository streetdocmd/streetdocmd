import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Money patients actually paid, read from the paid records themselves
 * (the payments table is never marked successful, so it can't be used).
 *
 *   gmv  everything patients paid
 *   net  what StreetdocMD keeps: visit commission + service charges,
 *        pharmacy commission, and lab orders less the lab's price
 *
 * Refunded records are left out.
 */
export type Revenue = { gmv: number; net: number };

const notRefunded = "refund_status.is.null,refund_status.neq.refunded";
const n = (v: unknown) => Number(v ?? 0) || 0;

export async function revenueSince(db: SupabaseClient, sinceIso?: string): Promise<Revenue> {
  let visits = db.from("bookings")
    .select("fee, service_charge, commission")
    .eq("payment_status", "successful")
    .or(notRefunded);
  let pharmacy = db.from("prescription_orders")
    .select("total_amount, commission_amount")
    .eq("payment_status", "paid");
  let labs = db.from("investigation_orders")
    .select("amount_paid, total_amount, lab_price_total, tests_total")
    .eq("payment_status", "paid")
    .or(notRefunded);
  if (sinceIso) {
    visits = visits.gte("created_at", sinceIso);
    pharmacy = pharmacy.gte("created_at", sinceIso);
    labs = labs.gte("paid_at", sinceIso);
  }
  const [v, p, l] = await Promise.all([visits, pharmacy, labs]);

  let gmv = 0, net = 0;
  for (const b of v.data ?? []) {
    gmv += n(b.fee) + n(b.service_charge);
    net += n(b.commission) + n(b.service_charge);
  }
  for (const o of p.data ?? []) {
    gmv += n(o.total_amount);
    net += n(o.commission_amount);
  }
  for (const o of l.data ?? []) {
    const paid = n(o.amount_paid) || n(o.total_amount);
    gmv += paid;
    net += Math.max(0, paid - (n(o.lab_price_total) || n(o.tests_total)));
  }
  return { gmv, net };
}
