"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function ClinicVerifyButton({ providerId, verified }: { providerId: string; verified: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: "verify" | "unverify") {
    if (action === "unverify" && !confirm("Remove the check? Patients won't be able to book clinic consultations with this specialist until it's checked again.")) return;
    setBusy(true);
    setError("");
    const res = await fetch(`/api/providers/${providerId}/clinic`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { setError((await res?.json().catch(() => null))?.error ?? "Couldn't save. Please try again."); return; }
    router.refresh();
  }

  return (
    <div className="mt-3">
      {verified ? (
        <button type="button" onClick={() => run("unverify")} disabled={busy} className="text-xs font-medium text-gray-500 hover:text-red-600">
          {busy ? "Saving…" : "Remove check"}
        </button>
      ) : (
        <button type="button" onClick={() => run("verify")} disabled={busy} className="btn-primary text-sm">
          {busy ? "Saving…" : "Mark venue checked"}
        </button>
      )}
      {error && <p role="alert" className="mt-1 text-xs font-semibold text-red-600">{error}</p>}
    </div>
  );
}
