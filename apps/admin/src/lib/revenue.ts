import type { SupabaseClient } from "@supabase/supabase-js";
import { SERVICE_LABELS } from "@/lib/shared";

/**
 * The money ledger, read from the paid records themselves (the payments
 * table is never marked successful, so it can't be used).
 *
 * Income rows (what patients paid):
 *   visit     bookings paid through Paystack; StreetdocMD keeps the
 *             commission plus any service charge, the provider the rest
 *   pharmacy  prescription orders paid; StreetdocMD keeps the commission
 *   lab       lab orders paid; StreetdocMD keeps what's left after the
 *             lab's price
 * Money out:
 *   refund    a refunded visit or lab order (its income row then counts 0)
 *   payout    a provider withdrawal sent through Paystack
 */
export type Stream = "visit" | "pharmacy" | "lab";
export type Kind = Stream | "refund" | "payout";

export type LedgerRow = {
  id: string;
  at: string;            // ISO time the money moved
  kind: Kind;
  ref: string;           // short reference shown to people
  label: string;         // service, order type or "Provider payout"
  party: string;         // patient (income) or provider (payout)
  amount: number;        // patient paid (+), refunded or paid out (−)
  revenue: number;       // what StreetdocMD keeps from this row
  partner: number;       // the provider's, pharmacy's or lab's share
  status: string;
};

export type Revenue = { gmv: number; net: number };

const n = (v: unknown) => Number(v ?? 0) || 0;
const short = (id: string) => id.slice(0, 8).toUpperCase();
const PAGE = 1000;

/** Every row, past PostgREST's 1,000-row page limit */
async function all<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

export async function loadLedger(db: SupabaseClient, sinceIso?: string, untilIso?: string): Promise<LedgerRow[]> {
  const within = <Q extends { gte: any; lt: any }>(q: Q, col: string): Q => {
    let r = q;
    if (sinceIso) r = r.gte(col, sinceIso);
    if (untilIso) r = r.lt(col, untilIso);
    return r;
  };

  const [visits, pharmacy, labs, refundedVisits, refundedLabs, payouts] = await Promise.all([
    all<any>((a, b) => within(db.from("bookings")
      .select("id, created_at, service_type, fee, service_charge, commission, net_payout, status, refund_status, patient_id")
      .eq("payment_status", "successful"), "created_at").order("created_at").range(a, b)),
    all<any>((a, b) => within(db.from("prescription_orders")
      .select("id, created_at, total_amount, commission_amount, status, patient_id")
      .eq("payment_status", "paid"), "created_at").order("created_at").range(a, b)),
    all<any>((a, b) => within(db.from("investigation_orders")
      .select("id, paid_at, amount_paid, total_amount, lab_price_total, tests_total, status, refund_status, patient_id")
      .eq("payment_status", "paid"), "paid_at").order("paid_at").range(a, b)),
    // Refunds are dated when the record last changed (there is no refunded_at)
    all<any>((a, b) => within(db.from("bookings")
      .select("id, updated_at, fee, service_charge, patient_id")
      .eq("refund_status", "refunded"), "updated_at").order("updated_at").range(a, b)),
    all<any>((a, b) => within(db.from("investigation_orders")
      .select("id, updated_at, amount_paid, total_amount, patient_id")
      .eq("refund_status", "refunded"), "updated_at").order("updated_at").range(a, b)),
    all<any>((a, b) => within(db.from("withdrawals")
      .select("id, requested_at, processed_at, amount, status, provider_id")
      .in("status", ["approved", "processed"]), "requested_at").order("requested_at").range(a, b)),
  ]);

  // Names for the people involved, in two lookups
  const patientIds = [...new Set([...visits, ...pharmacy, ...labs, ...refundedVisits, ...refundedLabs].map(r => r.patient_id).filter(Boolean))];
  const providerIds = [...new Set(payouts.map(r => r.provider_id).filter(Boolean))];
  const names = new Map<string, string>();
  for (let i = 0; i < patientIds.length; i += 200) {
    const { data } = await db.from("users").select("id, name").in("id", patientIds.slice(i, i + 200));
    for (const u of data ?? []) names.set(u.id, u.name ?? "");
  }
  for (let i = 0; i < providerIds.length; i += 200) {
    const { data } = await db.from("providers").select("id, name").in("id", providerIds.slice(i, i + 200));
    for (const p of data ?? []) names.set(p.id, p.name ?? "");
  }
  const who = (id: string | null) => (id && names.get(id)) || "—";

  const rows: LedgerRow[] = [];
  for (const b of visits) {
    const paid = n(b.fee) + n(b.service_charge);
    const refunded = b.refund_status === "refunded";
    rows.push({
      id: `v-${b.id}`, at: b.created_at, kind: "visit", ref: short(b.id),
      label: (SERVICE_LABELS as Record<string, string>)[b.service_type] ?? b.service_type ?? "Visit",
      party: who(b.patient_id), amount: paid,
      revenue: refunded ? 0 : n(b.commission) + n(b.service_charge),
      partner: refunded ? 0 : n(b.net_payout) || Math.max(0, n(b.fee) - n(b.commission)),
      status: refunded ? "refunded" : b.status,
    });
  }
  for (const o of pharmacy) {
    const paid = n(o.total_amount);
    rows.push({
      id: `p-${o.id}`, at: o.created_at, kind: "pharmacy", ref: short(o.id), label: "Medicines order",
      party: who(o.patient_id), amount: paid, revenue: n(o.commission_amount),
      partner: Math.max(0, paid - n(o.commission_amount)), status: o.status,
    });
  }
  for (const o of labs) {
    const paid = n(o.amount_paid) || n(o.total_amount);
    const refunded = o.refund_status === "refunded";
    const labShare = n(o.lab_price_total) || n(o.tests_total);
    rows.push({
      id: `l-${o.id}`, at: o.paid_at, kind: "lab", ref: short(o.id), label: "Lab tests",
      party: who(o.patient_id), amount: paid,
      revenue: refunded ? 0 : Math.max(0, paid - labShare), partner: refunded ? 0 : Math.min(paid, labShare),
      status: refunded ? "refunded" : o.status,
    });
  }
  for (const b of refundedVisits) {
    rows.push({
      id: `rv-${b.id}`, at: b.updated_at, kind: "refund", ref: short(b.id), label: "Visit refund",
      party: who(b.patient_id), amount: -(n(b.fee) + n(b.service_charge)), revenue: 0, partner: 0, status: "refunded",
    });
  }
  for (const o of refundedLabs) {
    rows.push({
      id: `rl-${o.id}`, at: o.updated_at, kind: "refund", ref: short(o.id), label: "Lab order refund",
      party: who(o.patient_id), amount: -(n(o.amount_paid) || n(o.total_amount)), revenue: 0, partner: 0, status: "refunded",
    });
  }
  for (const w of payouts) {
    rows.push({
      id: `w-${w.id}`, at: w.processed_at ?? w.requested_at, kind: "payout", ref: short(w.id), label: "Provider payout",
      party: who(w.provider_id), amount: -n(w.amount), revenue: 0, partner: 0,
      status: w.status === "processed" ? "paid" : "sending",
    });
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at));
}

export const isIncome = (r: LedgerRow) => r.kind === "visit" || r.kind === "pharmacy" || r.kind === "lab";

/** Paid by patients (refunded payments left out) and what StreetdocMD kept */
export function totals(rows: LedgerRow[]): Revenue {
  let gmv = 0, net = 0;
  for (const r of rows) {
    if (!isIncome(r) || r.status === "refunded") continue;
    gmv += r.amount;
    net += r.revenue;
  }
  return { gmv, net };
}

export async function revenueSince(db: SupabaseClient, sinceIso?: string): Promise<Revenue> {
  return totals(await loadLedger(db, sinceIso));
}
