"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmModal from "@/components/ui/ConfirmModal";

/** For a payout made from the company bank account instead of through Paystack. */
export default function MarkPaidManuallyButton({ id, summary }: { id: string; summary: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function markPaid() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/withdrawals/${id}/mark-paid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(body?.error ?? `Request failed (${res.status}).`); return; }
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
      <button onClick={() => { setError(null); setOpen(true); }} className="btn-secondary px-3 py-1.5 text-xs">
        Mark as paid manually
      </button>
      <ConfirmModal
        open={open}
        title="Mark as paid manually?"
        tone="success"
        confirmLabel={loading ? "Saving…" : "Mark as paid"}
        loading={loading}
        error={error}
        onConfirm={markPaid}
        onCancel={() => !loading && setOpen(false)}
      >
        <p>Only do this once you&apos;ve already sent <strong>{summary}</strong> from your own bank account.</p>
        <p>Nothing is sent through Paystack. The payout is recorded as paid and the provider is told it has arrived.</p>
        <label className="block text-sm font-medium text-gray-700">
          Bank transfer reference <span className="font-normal text-gray-400">(optional)</span>
          <input value={reference} onChange={e => setReference(e.target.value)} maxLength={120}
            placeholder="e.g. the session ID from your bank app"
            className="mt-1 block w-full rounded-lg border border-gray-200 px-3 py-2 text-sm" />
        </label>
      </ConfirmModal>
    </>
  );
}
