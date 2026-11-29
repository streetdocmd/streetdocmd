import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase-server";
import { requireAdminApi } from "@/lib/admin-auth";
import {
  PaystackError, createRecipient, matchBank, namesMatch, nigerianBanks, resolveAccount, sendTransfer,
} from "@/lib/paystack-transfers";

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/**
 * Sends a pending withdrawal to the provider's bank through Paystack.
 *
 * The amount was already reserved from the wallet when the provider asked
 * for it (migration 081), so nothing is deducted here. Statuses:
 *   pending   → approved   the transfer is with Paystack
 *   approved  → processed  Paystack confirmed it (here, or the webhook)
 *   approved  → failed     Paystack couldn't deliver it; the amount goes
 *                          back into the wallet automatically
 */
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const auth = await requireAdminApi();
    if ("response" in auth) return auth.response;
    const admin = createAdminSupabase();

    const { data: w } = await admin
      .from("withdrawals")
      .select("id, provider_id, amount, bank_name, account_number, account_name, status, providers(name)")
      .eq("id", params.id)
      .maybeSingle();
    if (!w) return fail("Withdrawal not found.", 404);
    if (w.status !== "pending") return fail("This withdrawal is no longer pending — it may already have been sent.", 409);

    // Check the bank and the account before any money moves
    const bank = matchBank(w.bank_name ?? "", await nigerianBanks());
    if (!bank) {
      return fail(`We couldn't match the bank "${w.bank_name}" to a Paystack bank. Ask the provider to correct the bank name on their profile, then have them request again.`);
    }
    let holder: string;
    try {
      holder = await resolveAccount(w.account_number, bank.code);
    } catch (e) {
      return fail(`${bank.name} didn't recognise account ${w.account_number}: ${e instanceof Error ? e.message : "unknown error"}. Check the details with the provider.`);
    }
    if (w.account_name && !namesMatch(holder, w.account_name)) {
      return fail(`Account ${w.account_number} at ${bank.name} belongs to "${holder}", not "${w.account_name}". Nothing was sent. Check with the provider.`, 409);
    }

    // Claim it, so a double-click or a second admin can't send it twice
    const { data: claimed } = await admin
      .from("withdrawals")
      .update({ status: "approved", processed_by: auth.user.id, failure_reason: null })
      .eq("id", w.id)
      .eq("status", "pending")
      .select("id");
    if (!claimed?.length) return fail("This withdrawal is no longer pending — it may already have been sent.", 409);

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
        return fail(`Paystack didn't send it: ${e.message}`, 502);
      }
      // No clear answer (e.g. a timeout): it may have gone. Leave it as sent;
      // the webhook will mark it paid or failed.
      return fail("We couldn't confirm the transfer with Paystack. Check Transfers in your Paystack dashboard before trying anything else — it will update here automatically.", 504);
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
      return NextResponse.json({
        ok: true,
        message: "Paystack is waiting for an OTP. Finish the transfer in your Paystack dashboard, and turn off OTP for transfers (Settings → Preferences) so future payouts go straight through.",
      });
    }
    return NextResponse.json({
      ok: true,
      message: transfer.status === "success" ? "Sent." : "Sent to Paystack. It will show as paid once the bank confirms.",
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unexpected server error." }, { status: 500 });
  }
}
