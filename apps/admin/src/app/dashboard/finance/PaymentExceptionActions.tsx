"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

// Mark a payment we couldn't apply as refunded, or as needing no refund
export default function PaymentExceptionActions({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function close(status: "refunded" | "resolved") {
    let note: string | null = null;
    if (status === "resolved") {
      note = window.prompt("Why doesn't this need a refund?");
      if (note === null) return;
    }
    setBusy(status);
    setError("");
    const res = await fetch(`/api/payments/exceptions/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, note }),
    }).catch(() => null);
    const json = await res?.json().catch(() => ({}));
    setBusy(null);
    if (!res?.ok) { setError(json?.error ?? "Couldn't save. Try again."); return; }
    router.refresh();
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <button type="button" onClick={() => close("refunded")} disabled={busy !== null} className="btn-primary !px-3 !py-1.5 !text-xs">
          {busy === "refunded" ? "Saving…" : "Mark refunded"}
        </button>
        <button type="button" onClick={() => close("resolved")} disabled={busy !== null} className="btn-secondary !px-3 !py-1.5 !text-xs">
          {busy === "resolved" ? "Saving…" : "Not needed"}
        </button>
      </div>
      {error && <span className="text-xs text-red-600" role="alert">{error}</span>}
    </div>
  );
}
