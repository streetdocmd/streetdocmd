// Sending a provider payout through Paystack (server only). Used by the
// admin's Approve button and by automatic payouts (migration 086).
import { createAdminSupabase } from "@/lib/supabase-server";
import {
  PaystackError, createRecipient, matchBank, namesMatch, nigerianBanks, resolveAccount, sendTransfer,
} from "@/lib/paystack-transfers";

type Admin = ReturnType<typeof createAdminSupabase>;

export type SendResult =
  | { ok: true; message: string; otp: boolean }
  /** Nothing was sent: the bank or account details are wrong (the provider must fix them) */
  | { ok: false; kind: "account"; error: string; status: number }
  /** Nothing was sent: Paystack refused (no balance, Transfers off, ...). The withdrawal is pending again */
  | { ok: false; kind: "paystack"; error: string; status: number }
  /** Not pending any more, or not found */
  | { ok: false; kind: "state"; error: string; status: number }
  /** No clear answer from Paystack: it may have gone. Left as sent; the webhook settles it */
  | { ok: false; kind: "unknown"; error: string; status: number };

/**
 * Sends a pending withdrawal to the provider's bank through Paystack.
 *
 * The amount was already reserved from the wallet when the withdrawal was
 * created (migration 081), so nothing is deducted here. Statuses:
 *   pending   → approved   the transfer is with Paystack
 *   approved  → processed  Paystack confirmed it (here, or the webhook)
 *   approved  → failed     Paystack couldn't deliver it; the amount goes
 *                          back into the wallet automatically
 */
export async function sendWithdrawal(admin: Admin, id: string, actorId: string | null): Promise<SendResult> {
  const { data: w } = await admin
    .from("withdrawals")
    .select("id, provider_id, amount, bank_name, account_number, account_name, status, providers(name)")
    .eq("id", id)
    .maybeSingle();
  if (!w) return { ok: false, kind: "state", error: "Withdrawal not found.", status: 404 };
  if (w.status !== "pending") {
    return { ok: false, kind: "state", error: "This withdrawal is no longer pending — it may already have been sent.", status: 409 };
  }

  // Check the bank and the account before any money moves
  const bank = matchBank(w.bank_name ?? "", await nigerianBanks());
  if (!bank) {
    return { ok: false, kind: "account", status: 400,
      error: `We couldn't match the bank "${w.bank_name}" to a Paystack bank. Ask the provider to correct the bank name on their profile.` };
  }
  let holder: string;
  try {
    holder = await resolveAccount(w.account_number, bank.code);
  } catch (e) {
    return { ok: false, kind: "account", status: 400,
      error: `${bank.name} didn't recognise account ${w.account_number}: ${e instanceof Error ? e.message : "unknown error"}. Check the details with the provider.` };
  }
  if (w.account_name && !namesMatch(holder, w.account_name)) {
    return { ok: false, kind: "account", status: 409,
      error: `Account ${w.account_number} at ${bank.name} belongs to "${holder}", not "${w.account_name}". Nothing was sent. Check with the provider.` };
  }

  // Claim it, so a double-click, a second admin or the hourly job can't send it twice
  const { data: claimed } = await admin
    .from("withdrawals")
    .update({ status: "approved", processed_by: actorId, failure_reason: null })
    .eq("id", w.id)
    .eq("status", "pending")
    .select("id");
  if (!claimed?.length) {
    return { ok: false, kind: "state", error: "This withdrawal is no longer pending — it may already have been sent.", status: 409 };
  }

  const providerName = (Array.isArray(w.providers) ? w.providers[0] : w.providers as any)?.name ?? "provider";
  let recipient: string;
  let transfer: { status: string; transfer_code: string };
  try {
    recipient = await createRecipient(holder, w.account_number, bank.code);
    transfer = await sendTransfer({
      amountNaira: Number(w.amount),
      recipient,
      reference: w.id,
      reason: `StreetdocMD payout to ${providerName}`,
    });
  } catch (e) {
    if (e instanceof PaystackError) {
      // Paystack refused it, so nothing was sent: put it back for another try
      await admin.from("withdrawals").update({ status: "pending", failure_reason: e.message }).eq("id", w.id);
      return { ok: false, kind: "paystack", error: `Paystack didn't send it: ${e.message}`, status: 502 };
    }
    return { ok: false, kind: "unknown", status: 504,
      error: "We couldn't confirm the transfer with Paystack. Check Transfers in your Paystack dashboard before trying anything else — it will update here automatically." };
  }

  const update: Record<string, unknown> = {
    paystack_recipient_code: recipient,
    paystack_transfer_code: transfer.transfer_code,
  };
  if (transfer.status === "success") {
    update.status = "processed";
    update.processed_at = new Date().toISOString();
  }
  await admin.from("withdrawals").update(update).eq("id", w.id);

  if (transfer.status === "otp") {
    return { ok: true, otp: true,
      message: "Paystack is waiting for an OTP. Finish the transfer in your Paystack dashboard, and turn off OTP for transfers (Settings → Preferences) so future payouts go straight through." };
  }
  return { ok: true, otp: false, message: transfer.status === "success" ? "Sent." : "Sent to Paystack. It will show as paid once the bank confirms." };
}
