"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmModal from "@/components/ui/ConfirmModal";

export default function ApproveWithdrawalButton({
  id,
  summary,
  warning = null,
}: {
  id: string;
  /** e.g. "₦25,000 to Jane Doe (GTBank 0123456789)" */
  summary: string;
  /** Shown in the confirm dialog, e.g. when requests exceed the wallet balance. */
  warning?: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function approve() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/withdrawals/${id}/approve`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body?.error ?? `Request failed (${res.status}).`);
        return;
      }
      // Sent, unless Paystack is waiting for an OTP: then say what to do
      if (typeof body?.message === "string" && body.message.includes("OTP")) {
        setError(body.message);
        router.refresh();
        return;
      }
      setOpen(false);
      router.refresh();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <button onClick={() => { setError(null); setOpen(true); }} className="btn-success px-3 py-1.5 text-xs">
        Send payout
      </button>
      <ConfirmModal
        open={open}
        title="Send this payout?"
        tone="success"
        confirmLabel={loading ? "Sending…" : "Send now"}
        loading={loading}
        error={error}
        onConfirm={approve}
        onCancel={() => !loading && setOpen(false)}
      >
        <p>Confirm the payout of <strong>{summary}</strong>.</p>
        {warning && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">{warning}</p>
        )}
        <p>
          This sends the money from your Paystack balance to the provider&apos;s bank. Paystack checks the account
          holder&apos;s name first and nothing is sent if it doesn&apos;t match. The provider is told when it arrives.
        </p>
      </ConfirmModal>
    </>
  );
}
