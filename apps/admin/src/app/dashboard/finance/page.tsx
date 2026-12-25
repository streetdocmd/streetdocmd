import Link from "next/link";
import { Download, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { createAdminSupabase } from "@/lib/supabase-server";
import { formatNaira } from "@/lib/shared";
import { isIncome, loadLedger, totals, type LedgerRow } from "@/lib/revenue";
import {
  RANGES, bucketKey, bucketKeys, bucketLabel, lagosDateTime, rangeBounds, rangeKey, startOf, type RangeKey,
} from "@/lib/finance-period";
import PageHeader from "@/components/ui/PageHeader";
import EmptyState from "@/components/ui/EmptyState";
import ApproveWithdrawalButton from "./ApproveWithdrawalButton";
import MarkPaidManuallyButton from "./MarkPaidManuallyButton";
import PaymentExceptionActions from "./PaymentExceptionActions";
import AutoPayoutsToggle from "./AutoPayoutsToggle";
import CopyButton from "@/components/ui/CopyButton";
import { Legend, StreamBars, type ChartPoint } from "./FinanceCharts";
import { STREAMS, VIZ_CSS, type StreamKey } from "./streams";

export const dynamic = "force-dynamic";

const naira = (v: number) => formatNaira(Math.round(v));
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

const KIND_LABEL: Record<LedgerRow["kind"], string> = {
  visit: "Home visit", pharmacy: "Medicines", lab: "Lab tests", refund: "Refund", payout: "Provider payout",
};

async function getFinancials() {
  const db = createAdminSupabase();
  const [ledger, pendingWithdrawals, inFlight, wallets] = await Promise.all([
    loadLedger(db),
    db.from("withdrawals")
      .select("id, provider_id, amount, bank_name, account_number, account_name, requested_at, providers(name, wallet_balance)")
      .eq("status", "pending")
      .order("requested_at", { ascending: true }),
    // Payouts with Paystack, and recent failures
    db.from("withdrawals")
      .select("id, amount, status, failure_reason, account_name, bank_name, requested_at, providers(name)")
      .or(`status.eq.approved,and(status.eq.failed,requested_at.gte.${new Date(Date.now() - 14 * 86_400_000).toISOString()})`)
      .order("requested_at", { ascending: false }),
    db.from("providers").select("wallet_balance").gt("wallet_balance", 0),
  ]);
  return {
    ledger,
    pendingWithdrawals: pendingWithdrawals.data ?? [],
    inFlight: inFlight.data ?? [],
    walletTotal: (wallets.data ?? []).reduce((s, p) => s + Number(p.wallet_balance ?? 0), 0),
  };
}

function Delta({ now, before }: { now: number; before: number }) {
  if (!before) return <span className="text-xs text-gray-400">No earlier period to compare</span>;
  const change = (now - before) / before;
  const up = change >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium ${up ? "text-success" : "text-danger"}`}>
      <Icon size={14} aria-hidden />
      {up ? "+" : "−"}{pct(Math.abs(change))} on the previous period
    </span>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: React.ReactNode }) {
  return (
    <div className="card p-5">
      <p className="text-xs font-medium text-gray-500">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-gray-900">{value}</p>
      {sub && <p className="mt-1 text-xs text-gray-400">{sub}</p>}
    </div>
  );
}

export default async function FinancePage({ searchParams }: { searchParams: { range?: string } }) {
  const range: RangeKey = rangeKey(searchParams.range);
  const { since, prevSince } = rangeBounds(range);
  const [{ ledger, pendingWithdrawals, inFlight, walletTotal }, { data: refundsDue }, { data: payoutCfg }] = await Promise.all([
    getFinancials(),
    // Charges we couldn't apply: late, repeated or wrong amount (migration 085)
    createAdminSupabase().from("payment_exceptions")
      .select("id, reference, amount, kind, record_id, customer_email, reason, created_at, users!patient_id(name)")
      .eq("status", "refund_due").order("created_at", { ascending: false }),
    createAdminSupabase().from("payout_config").select("key, value").in("key", ["auto_payouts_enabled", "paused_reason", "min_amount"]),
  ]);
  const payoutSetting = Object.fromEntries((payoutCfg ?? []).map((r: any) => [r.key, r.value])) as Record<string, string | null>;
  const autoPayouts = payoutSetting.auto_payouts_enabled === "true";

  const inRange = (r: LedgerRow) => !since || new Date(r.at) >= since;
  const rows = ledger.filter(inRange);
  const prevRows = since && prevSince ? ledger.filter(r => { const t = new Date(r.at); return t >= prevSince && t < since; }) : [];

  // ── Revenue box ──
  const cur = totals(rows);
  const prev = totals(prevRows);
  const fromStart = (unit: "day" | "week" | "month") => totals(ledger.filter(r => new Date(r.at) >= startOf(unit))).net;
  const periods = [
    { label: "Today", value: fromStart("day") },
    { label: "This week", value: fromStart("week") },
    { label: "This month", value: fromStart("month") },
    { label: "All time", value: totals(ledger).net },
  ];

  // ── Tiles ──
  const income = rows.filter(r => isIncome(r) && r.status !== "refunded");
  const refunds = rows.filter(r => r.kind === "refund");
  const payouts = rows.filter(r => r.kind === "payout");
  const paidOut = payouts.filter(r => r.status === "paid").reduce((s, r) => s - r.amount, 0);
  const sending = payouts.filter(r => r.status === "sending").reduce((s, r) => s - r.amount, 0);
  const requested = (pendingWithdrawals as any[]).reduce((s, w) => s + Number(w.amount ?? 0), 0)
    + (inFlight as any[]).filter(w => w.status === "approved").reduce((s, w) => s + Number(w.amount ?? 0), 0);

  // ── Charts: buckets from the first payment (all time) or the range start ──
  const bucket = RANGES[range].bucket;
  const firstAt = since ?? (ledger.length ? new Date(ledger[ledger.length - 1].at) : startOf("month"));
  const blank = (): Record<StreamKey, number> => ({ visit: 0, pharmacy: 0, lab: 0 });
  const revenueBy = new Map(bucketKeys(bucket, firstAt).map(k => [k, blank()]));
  const paidBy = new Map([...revenueBy.keys()].map(k => [k, blank()]));
  for (const r of income) {
    const k = bucketKey(bucket, r.at);
    const s = r.kind as StreamKey;
    if (revenueBy.has(k)) { revenueBy.get(k)![s] += r.revenue; paidBy.get(k)![s] += r.amount; }
  }
  const series = (m: Map<string, Record<StreamKey, number>>): ChartPoint[] =>
    [...m].map(([k, v]) => ({ label: bucketLabel(bucket, k), ...v }));

  // ── By service ──
  const byService = new Map<string, { stream: StreamKey; count: number; paid: number; revenue: number }>();
  for (const r of income) {
    const e = byService.get(r.label) ?? { stream: r.kind as StreamKey, count: 0, paid: 0, revenue: 0 };
    e.count++; e.paid += r.amount; e.revenue += r.revenue;
    byService.set(r.label, e);
  }
  const services = [...byService].sort((a, b) => b[1].revenue - a[1].revenue);
  const color = (s: StreamKey) => STREAMS.find(x => x.key === s)!.color;

  // Requests reserve their amount from the wallet (migration 081), so the
  // balance shown is what's left after them; below zero means the records
  // don't add up and the payout should be checked first.
  const pendingByProvider = new Map<string, number>();
  for (const w of pendingWithdrawals as any[]) {
    pendingByProvider.set(w.provider_id, (pendingByProvider.get(w.provider_id) ?? 0) + Number(w.amount ?? 0));
  }

  const recent = rows.slice(0, 50);

  return (
    <div className="fin-viz">
      <style>{VIZ_CSS}</style>
      <PageHeader
        title="Finance"
        description="Revenue, money paid by patients, provider payouts and the full transaction record. Times are Lagos time."
        actions={
          <a href={`/api/finance/export?range=${range}`} className="btn-secondary inline-flex items-center gap-1.5">
            <Download size={15} aria-hidden /> Download CSV
          </a>
        }
      />

      {/* Period filter: drives everything below except the revenue box's fixed periods */}
      <nav aria-label="Period" className="mb-5 inline-flex rounded-lg border border-gray-200 bg-white p-1">
        {(Object.keys(RANGES) as RangeKey[]).map(k => (
          <Link key={k} href={`/dashboard/finance?range=${k}`} scroll={false}
            aria-current={k === range ? "page" : undefined}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${k === range ? "bg-brand text-white" : "text-gray-600 hover:text-gray-900"}`}>
            {RANGES[k].label}
          </Link>
        ))}
      </nav>

      {/* Automatic payouts (migration 086) */}
      <section className="card mb-4 flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between" aria-labelledby="auto-payouts-heading">
        <div>
          <h2 id="auto-payouts-heading" className="text-sm font-semibold text-gray-900">
            Automatic payouts: <span className={autoPayouts ? "text-green-700" : "text-gray-500"}>{autoPayouts ? "On" : "Off"}</span>
          </h2>
          <p className="mt-0.5 max-w-2xl text-xs text-gray-500">
            Every hour, each provider&apos;s earnings from completed visits (from {formatNaira(Number(payoutSetting.min_amount ?? 1000))} up) go to their bank through Paystack.
            StreetdocMD&apos;s commission stays in the Paystack balance.
          </p>
          {!autoPayouts && payoutSetting.paused_reason && (
            <p className="mt-1.5 text-xs font-medium text-red-600">Switched off automatically: {payoutSetting.paused_reason}</p>
          )}
        </div>
        <AutoPayoutsToggle enabled={autoPayouts} />
      </section>

      {(refundsDue ?? []).length > 0 && (
        <section className="card mb-4 border-red-200" aria-labelledby="refunds-due-heading">
          <div className="border-b border-gray-100 px-5 py-4">
            <h2 id="refunds-due-heading" className="text-sm font-semibold text-red-700">
              Payments to refund <span className="ml-1 text-xs font-normal text-gray-400">({refundsDue!.length})</span>
            </h2>
            <p className="mt-0.5 text-xs text-gray-500">
              Patients were charged, but the payment couldn&apos;t be applied. Refund each one from the transaction in Paystack (search the reference), then mark it here.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead><tr><th>Patient</th><th>Amount</th><th>Why</th><th>Paystack reference</th><th>When</th><th></th></tr></thead>
              <tbody>
                {refundsDue!.map((x: any) => {
                  const who = (Array.isArray(x.users) ? x.users[0] : x.users)?.name ?? x.customer_email ?? "Unknown";
                  const href = x.kind === "booking" && x.record_id ? `/dashboard/bookings/${x.record_id}`
                    : x.kind === "investigation_order" ? "/dashboard/labs" : x.kind === "prescription_order" ? "/dashboard/pharmacy" : null;
                  return (
                    <tr key={x.id}>
                      <td className="font-medium text-gray-900">
                        {who}
                        {x.customer_email && who !== x.customer_email && <span className="block text-xs font-normal text-gray-500">{x.customer_email}</span>}
                      </td>
                      <td className="whitespace-nowrap font-medium text-gray-900">{formatNaira(Number(x.amount))}</td>
                      <td className="min-w-[220px] text-gray-700">
                        {x.reason}
                        {href && <Link href={href} className="block text-xs font-semibold text-blue-brand hover:underline">Open the {x.kind === "booking" ? "visit" : "order"}</Link>}
                      </td>
                      <td className="font-mono text-xs text-gray-600">{x.reference}</td>
                      <td className="whitespace-nowrap text-gray-500">
                        {new Date(x.created_at).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" })}
                      </td>
                      <td><PaymentExceptionActions id={x.id} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Revenue only */}
      <section className="card mb-4 p-5" aria-labelledby="revenue-heading">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 id="revenue-heading" className="text-sm font-semibold text-gray-900">Platform revenue</h2>
            <p className="text-xs text-gray-500">What StreetdocMD keeps after providers, pharmacies and labs are paid · {RANGES[range].label.toLowerCase()}</p>
            <p className="mt-2 text-4xl font-bold tabular-nums tracking-tight text-gray-900">{naira(cur.net)}</p>
            <div className="mt-1">{since ? <Delta now={cur.net} before={prev.net} /> : <span className="text-xs text-gray-400">Since the first payment</span>}</div>
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:w-[560px]">
            {periods.map(p => (
              <div key={p.label} className="rounded-lg bg-page px-3 py-2.5">
                <dt className="text-xs text-gray-500">{p.label}</dt>
                <dd className="mt-0.5 text-base font-semibold tabular-nums text-gray-900">{naira(p.value)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Paid by patients" value={naira(cur.gmv)}
          sub={<>{income.length} payment{income.length === 1 ? "" : "s"}{income.length ? ` · ${naira(cur.gmv / income.length)} average` : ""}</>} />
        <Tile label="Take rate" value={cur.gmv ? pct(cur.net / cur.gmv) : "—"} sub="Platform revenue ÷ paid by patients" />
        <Tile label="Paid to providers" value={naira(paidOut)}
          sub={sending ? `${naira(sending)} still with Paystack` : "Payouts confirmed by the bank"} />
        <Tile label="Owed to providers now" value={naira(walletTotal + requested)}
          sub={`${naira(walletTotal)} in wallets · ${naira(requested)} requested`} />
      </div>
      {refunds.length > 0 && (
        <p className="-mt-3 mb-6 text-xs text-gray-500">
          {refunds.length} refund{refunds.length === 1 ? "" : "s"} in this period, {naira(refunds.reduce((s, r) => s - r.amount, 0))} in total. Refunded payments are left out of the figures above.
        </p>
      )}

      {/* Charts */}
      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        {[
          { title: "Platform revenue", data: series(revenueBy) },
          { title: "Paid by patients", data: series(paidBy) },
        ].map(c => (
          <section key={c.title} className="card p-5">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-gray-900">
                {c.title} <span className="font-normal text-gray-400">· by {bucket}</span>
              </h2>
              <Legend />
            </div>
            <StreamBars data={c.data} empty="No payments in this period" />
          </section>
        ))}
      </div>

      {/* By service */}
      <section className="card mb-6">
        <div className="border-b border-gray-100 px-5 py-4">
          <h2 className="text-sm font-semibold text-gray-900">Revenue by service</h2>
          <p className="mt-0.5 text-xs text-gray-500">{RANGES[range].label}, refunds left out</p>
        </div>
        {services.length === 0 ? (
          <EmptyState compact icon={Wallet} title="No payments in this period" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr><th>Service</th><th className="text-right">Payments</th><th className="text-right">Paid by patients</th><th className="text-right">Platform revenue</th><th className="w-[30%]">Share of revenue</th></tr>
              </thead>
              <tbody>
                {services.map(([label, s]) => {
                  const share = cur.net ? s.revenue / cur.net : 0;
                  return (
                    <tr key={label}>
                      <td className="font-medium text-gray-900">
                        <span className="mr-2 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: color(s.stream) }} aria-hidden />
                        {label}
                      </td>
                      <td className="text-right tabular-nums">{s.count}</td>
                      <td className="text-right tabular-nums">{naira(s.paid)}</td>
                      <td className="text-right font-medium tabular-nums text-gray-900">{naira(s.revenue)}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          <div className="h-2 flex-1 rounded-full bg-track" aria-hidden>
                            <div className="h-2 rounded-full" style={{ width: `${Math.max(share * 100, share ? 2 : 0)}%`, background: color(s.stream) }} />
                          </div>
                          <span className="w-12 text-right text-xs tabular-nums text-gray-600">{pct(share)}</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="px-5 py-4 border-b border-gray-100">
          <h2 className="text-sm font-semibold text-gray-900">
            Pending withdrawals <span className="ml-1 text-xs font-normal text-gray-400">({pendingWithdrawals.length})</span>
          </h2>
          <p className="text-xs text-gray-400 mt-0.5">Oldest first. "Send payout" checks the account with Paystack and sends the money.</p>
        </div>
        {pendingWithdrawals.length === 0 ? (
          <EmptyState compact icon={Wallet} title="No pending withdrawals" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr><th>Provider</th><th>Pay to</th><th>Amount</th><th>Wallet balance</th><th>Requested</th><th className="text-right">Action</th></tr>
              </thead>
              <tbody>
                {pendingWithdrawals.map((w: any) => {
                  const prov = Array.isArray(w.providers) ? w.providers[0] : w.providers;
                  const providerName = prov?.name ?? "—";
                  const balance = prov?.wallet_balance != null ? Number(prov.wallet_balance) : null;
                  const pendingTotal = pendingByProvider.get(w.provider_id) ?? Number(w.amount);
                  const overdrawn = balance != null && balance < 0;
                  return (
                    <tr key={w.id}>
                      <td className="font-medium text-gray-900">{providerName}</td>
                      <td className="min-w-[190px]">
                        <span className="block font-medium text-gray-900">{w.account_name || "—"}</span>
                        <span className="block text-xs text-gray-500">{w.bank_name}</span>
                        <span className="mt-0.5 flex items-center gap-2">
                          <span className="font-mono text-sm text-gray-900">{w.account_number}</span>
                          {w.account_number && <CopyButton value={String(w.account_number)} />}
                        </span>
                      </td>
                      <td className="font-medium text-gray-900 whitespace-nowrap">{formatNaira(Number(w.amount))}</td>
                      <td className="whitespace-nowrap">
                        <span className={overdrawn ? "font-semibold text-red-600" : "text-gray-700"}>
                          {balance != null ? formatNaira(balance) : "—"}
                        </span>
                        {pendingTotal !== Number(w.amount) && (
                          <p className="text-xs text-gray-400">{formatNaira(pendingTotal)} pending in total</p>
                        )}
                        {overdrawn && <p className="text-xs text-red-600">Requests exceed earnings</p>}
                      </td>
                      <td className="text-gray-500 whitespace-nowrap">{new Date(w.requested_at).toLocaleDateString("en-NG")}</td>
                      <td className="text-right">
                        <div className="flex flex-col items-end gap-1.5">
                          <ApproveWithdrawalButton
                            id={w.id}
                            warning={overdrawn ? `This provider's requests (${formatNaira(pendingTotal)}) are more than they've earned. Check before sending.` : null}
                            summary={`${formatNaira(Number(w.amount))} to ${w.account_name} (${w.bank_name} ${w.account_number})`}
                          />
                          <MarkPaidManuallyButton id={w.id} summary={`${formatNaira(Number(w.amount))} to ${w.account_name} (${w.bank_name} ${w.account_number})`} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {inFlight.length > 0 && (
        <section className="card mt-6">
          <div className="px-5 py-4 border-b border-gray-100">
            <h2 className="text-sm font-semibold text-gray-900">With Paystack, and recent failures</h2>
            <p className="text-xs text-gray-500 mt-0.5">Sending payouts update here when the bank confirms. A failed payout goes back into the provider&apos;s wallet.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead><tr><th>Provider</th><th>Amount</th><th>Account</th><th>Status</th></tr></thead>
              <tbody>
                {inFlight.map((w: any) => {
                  const prov = Array.isArray(w.providers) ? w.providers[0] : w.providers;
                  return (
                    <tr key={w.id}>
                      <td className="font-medium text-gray-900">{prov?.name ?? "—"}</td>
                      <td className="font-medium text-gray-900 whitespace-nowrap">{formatNaira(Number(w.amount))}</td>
                      <td className="text-gray-600">{w.account_name} · {w.bank_name}</td>
                      <td>
                        {w.status === "approved"
                          ? <span className="text-amber-700 font-medium">Sending</span>
                          : <span className="text-red-600 font-medium">Failed{w.failure_reason ? `: ${w.failure_reason}` : ""}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Transaction history */}
      <section className="card mt-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">
              Transaction history <span className="ml-1 text-xs font-normal text-gray-400">({rows.length})</span>
            </h2>
            <p className="mt-0.5 text-xs text-gray-500">
              {rows.length > recent.length ? `The latest ${recent.length}. ` : ""}Download the CSV for every transaction in {RANGES[range].label.toLowerCase()}, with each party&apos;s share.
            </p>
          </div>
          <a href={`/api/finance/export?range=${range}`} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline">
            <Download size={14} aria-hidden /> CSV
          </a>
        </div>
        {recent.length === 0 ? (
          <EmptyState compact icon={Wallet} title="No transactions in this period" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr><th>Date</th><th>Type</th><th>Reference</th><th>Details</th><th>Patient or provider</th><th className="text-right">Amount</th><th className="text-right">Platform revenue</th><th>Status</th></tr>
              </thead>
              <tbody>
                {recent.map(r => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap text-gray-500">{lagosDateTime(r.at)}</td>
                    <td className="whitespace-nowrap text-gray-700">{KIND_LABEL[r.kind]}</td>
                    <td className="font-mono text-xs text-gray-600">{r.ref}</td>
                    <td className="text-gray-700">{r.label}</td>
                    <td className="text-gray-700">{r.party}</td>
                    <td className={`whitespace-nowrap text-right font-medium tabular-nums ${r.amount < 0 ? "text-gray-700" : "text-gray-900"}`}>
                      {r.amount < 0 ? "−" : ""}{naira(Math.abs(r.amount))}
                    </td>
                    <td className="whitespace-nowrap text-right tabular-nums text-gray-700">{isIncome(r) ? naira(r.revenue) : "—"}</td>
                    <td className="whitespace-nowrap text-xs capitalize text-gray-500">{r.status.replace(/_/g, " ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
