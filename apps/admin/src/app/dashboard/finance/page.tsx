import { Wallet } from "lucide-react";
import { createServerSupabase } from "@/lib/supabase-server";
import { formatNaira } from "@/lib/shared";
import { revenueSince } from "@/lib/revenue";
import PageHeader from "@/components/ui/PageHeader";
import EmptyState from "@/components/ui/EmptyState";
import ApproveWithdrawalButton from "./ApproveWithdrawalButton";

export const dynamic = "force-dynamic";

async function getFinancials() {
  const supabase = createServerSupabase();
  // Day, week (from Sunday) and month boundaries in Lagos time (UTC+1)
  const LAGOS = 3600_000;
  const lagos = new Date(Date.now() + LAGOS);
  const at = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d) - LAGOS).toISOString();
  const [y, m, d] = [lagos.getUTCFullYear(), lagos.getUTCMonth(), lagos.getUTCDate()];
  const startOfDay = at(y, m, d);
  const startOfWeek = at(y, m, d - lagos.getUTCDay());
  const startOfMonth = at(y, m, 1);

  const [allTime, monthly, weekly, daily, pendingWithdrawals, inFlight] = await Promise.all([
    revenueSince(supabase),
    revenueSince(supabase, startOfMonth),
    revenueSince(supabase, startOfWeek),
    revenueSince(supabase, startOfDay),
    supabase
      .from("withdrawals")
      .select("id, provider_id, amount, bank_name, account_number, account_name, requested_at, providers(name, wallet_balance)")
      .eq("status", "pending")
      .order("requested_at", { ascending: true }),
    // Payouts with Paystack, and recent failures
    supabase
      .from("withdrawals")
      .select("id, amount, status, failure_reason, account_name, bank_name, requested_at, providers(name)")
      .or(`status.eq.approved,and(status.eq.failed,requested_at.gte.${new Date(Date.now() - 14 * 86_400_000).toISOString()})`)
      .order("requested_at", { ascending: false }),
  ]);

  return {
    allTime,
    monthly,
    weekly,
    daily,
    pendingWithdrawals: pendingWithdrawals.data ?? [],
    inFlight: inFlight.data ?? [],
  };
}

export default async function FinancePage() {
  const { allTime, monthly, weekly, daily, pendingWithdrawals, inFlight } = await getFinancials();

  // Requests reserve their amount from the wallet (migration 081), so the
  // balance shown is what's left after them; below zero means the records
  // don't add up and the payout should be checked first.
  const pendingByProvider = new Map<string, number>();
  for (const w of pendingWithdrawals as any[]) {
    pendingByProvider.set(w.provider_id, (pendingByProvider.get(w.provider_id) ?? 0) + Number(w.amount ?? 0));
  }

  const revenueCards = [
    { label: "Today", rev: daily },
    { label: "This week", rev: weekly },
    { label: "This month", rev: monthly },
    { label: "All time", rev: allTime },
  ];

  return (
    <div>
      <PageHeader title="Finance" description="Revenue, platform commission and provider payouts." />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {revenueCards.map(({ label, rev }) => (
          <div key={label} className="card p-5">
            <p className="text-xs font-medium text-gray-500">{label} <span className="text-gray-400">· Platform net</span></p>
            <p className="text-2xl font-bold text-gray-900 mt-1">{formatNaira(Math.round(rev.net))}</p>
            <p className="text-xs text-gray-400 mt-1">{formatNaira(Math.round(rev.gmv))} paid by patients</p>
          </div>
        ))}
      </div>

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
                <tr><th>Provider</th><th>Amount</th><th>Wallet balance</th><th>Bank</th><th>Account</th><th>Requested</th><th className="text-right">Action</th></tr>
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
                      <td className="text-gray-600">{w.bank_name}</td>
                      <td className="text-gray-600">
                        <span className="font-mono text-xs">{w.account_number}</span> · {w.account_name}
                      </td>
                      <td className="text-gray-500 whitespace-nowrap">{new Date(w.requested_at).toLocaleDateString("en-NG")}</td>
                      <td className="text-right">
                        <ApproveWithdrawalButton
                          id={w.id}
                          warning={overdrawn ? `This provider's requests (${formatNaira(pendingTotal)}) are more than they've earned. Check before sending.` : null}
                          summary={`${formatNaira(Number(w.amount))} to ${w.account_name} (${w.bank_name} ${w.account_number})`}
                        />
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
    </div>
  );
}
