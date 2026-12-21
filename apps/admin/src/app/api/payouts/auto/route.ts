import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase-server";
import { sendWithdrawal } from "@/lib/payouts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DAY = 24 * 3600_000;

/**
 * Automatic payouts (migration 086). Called hourly by the database job with
 * the shared secret. Sends each provider's whole available wallet to their
 * bank through Paystack. StreetdocMD's commission is never in the wallet, so
 * it stays in the Paystack balance.
 *
 *   * A payout Paystack refused earlier (e.g. balance too low) is retried.
 *   * Wrong bank details: that payout fails (the money returns to the wallet),
 *     the provider and admins are told, and it isn't tried again for a day.
 *   * Balance too low: stop and try again next hour; admins are told once a day.
 *   * Any other refusal (Transfers off, OTP on, ...): automatic payouts turn
 *     themselves off and admins are told; turn them back on from Finance.
 */
export async function POST(req: NextRequest) {
  const admin = createAdminSupabase();
  const { data: rows } = await admin.from("payout_config").select("key, value");
  const cfg = Object.fromEntries((rows ?? []).map(r => [r.key, r.value])) as Record<string, string | null>;

  const secret = req.headers.get("x-cron-secret") ?? "";
  if (!cfg.cron_secret || secret !== cfg.cron_secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (cfg.auto_payouts_enabled !== "true") return NextResponse.json({ skipped: "Automatic payouts are off" });

  const min = Math.max(100, Number(cfg.min_amount ?? 1000) || 1000);
  const setConfig = (key: string, value: string | null) =>
    admin.from("payout_config").upsert({ key, value });
  const alert = (title: string, body: string, provider: string | null = null, detail: string | null = null) =>
    admin.rpc("payout_alert", { p_title: title, p_body: body, p_provider: provider, p_detail: detail });

  // 1. Automatic payouts Paystack refused last time
  const { data: retry } = await admin.from("withdrawals").select("id").eq("auto", true).eq("status", "pending");

  // 2. New payouts: providers with enough in their wallet and bank details,
  //    nothing already on its way, and no failed automatic payout today
  const { data: providers } = await admin.from("providers")
    .select("id, wallet_balance, bank_name, bank_account_number, bank_account_name")
    .eq("verification_status", "verified")
    .not("bank_account_number", "is", null)
    .gte("wallet_balance", min);
  const ids = (providers ?? []).map(p => p.id);
  const { data: recent } = ids.length
    ? await admin.from("withdrawals").select("provider_id, status, auto, requested_at").in("provider_id", ids)
        .in("status", ["pending", "approved", "failed"])
    : { data: [] as any[] };
  const skip = new Set((recent ?? [])
    .filter(w => w.status !== "failed" || (w.auto && Date.now() - Date.parse(w.requested_at) < DAY))
    .map(w => w.provider_id));

  const created: string[] = [];
  for (const p of providers ?? []) {
    if (skip.has(p.id) || !p.bank_name) continue;
    const { data: w, error } = await admin.from("withdrawals").insert({
      provider_id: p.id,
      amount: Number(p.wallet_balance),
      bank_name: p.bank_name,
      account_number: p.bank_account_number,
      account_name: p.bank_account_name ?? "",
      status: "pending",
      auto: true,
    }).select("id").single();
    if (error) console.error("[payouts/auto] couldn't create payout", p.id, error);
    else created.push(w.id);
  }

  // 3. Send them
  const summary = { sent: 0, badDetails: 0, unconfirmed: 0, stopped: null as string | null };
  for (const id of [...(retry ?? []).map(r => r.id), ...created]) {
    const result = await sendWithdrawal(admin, id, null);
    if (result.ok) { summary.sent++; continue; }
    if (result.kind === "unknown" || result.kind === "state") { summary.unconfirmed++; continue; }

    if (result.kind === "account") {
      summary.badDetails++;
      const { data: w } = await admin.from("withdrawals")
        .update({ status: "failed", failure_reason: result.error }).eq("id", id).eq("status", "pending")
        .select("provider_id").maybeSingle();
      await alert("Automatic payout failed", "A provider's bank details didn't check out, so nothing was sent. The money is back in their wallet.",
        w?.provider_id ?? null, result.error);
      continue;
    }

    // Paystack refused: nothing was sent and the payout is pending again
    if (/balance/i.test(result.error)) {
      summary.stopped = "Paystack balance too low";
      const last = cfg.last_alert_at ? Date.parse(cfg.last_alert_at) : 0;
      if (Date.now() - last > DAY) {
        await alert("Payouts waiting for funds",
          "Your Paystack balance is too low to pay providers. Payouts will go out automatically once there's enough in it.",
          null, result.error);
        await setConfig("last_alert_at", new Date().toISOString());
      }
    } else {
      summary.stopped = result.error;
      await setConfig("auto_payouts_enabled", "false");
      await setConfig("paused_reason", result.error);
      await alert("Automatic payouts turned off",
        "Paystack refused a payout, so automatic payouts have been switched off. Fix the problem, then turn them back on in Finance.",
        null, result.error);
    }
    break;
  }

  return NextResponse.json({ created: created.length, ...summary });
}
