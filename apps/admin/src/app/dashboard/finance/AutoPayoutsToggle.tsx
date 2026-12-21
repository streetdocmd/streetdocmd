"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function AutoPayoutsToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function toggle() {
    if (!enabled && !window.confirm(
      "Turn on automatic payouts?\n\nEvery hour, each provider's available earnings will be sent to their bank through Paystack. Make sure Transfers are enabled and OTP for transfers is off in Paystack first.",
    )) return;
    setBusy(true);
    setError("");
    const res = await fetch("/api/payouts/settings", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !enabled }),
    }).catch(() => null);
    const json = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok) { setError(json?.error ?? "Couldn't save. Try again."); return; }
    router.refresh();
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" onClick={toggle} disabled={busy} className={enabled ? "btn-secondary" : "btn-primary"}>
        {busy ? "Saving…" : enabled ? "Turn off" : "Turn on"}
      </button>
      {error && <span className="text-xs text-red-600" role="alert">{error}</span>}
    </div>
  );
}
