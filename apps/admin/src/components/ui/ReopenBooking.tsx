"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { createClient } from "@/lib/supabase";

const WINDOWS = [
  { minutes: 60, label: "1 hour" },
  { minutes: 240, label: "4 hours" },
  { minutes: 1440, label: "24 hours" },
];

/**
 * Sends a visit request that ran out of time to a provider again, with a
 * longer window to accept, so the patient doesn't have to book and pay again
 * (migration 084). The offer never runs past the visit's scheduled time.
 */
export default function ReopenBooking({ bookingId, providers, defaultProviderId }: {
  bookingId: string;
  providers: { id: string; name: string }[];
  defaultProviderId: string | null;
}) {
  const router = useRouter();
  const [providerId, setProviderId] = useState(defaultProviderId ?? providers[0]?.id ?? "");
  const [minutes, setMinutes] = useState(240);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function reopen() {
    setBusy(true);
    setError("");
    const { data, error } = await createClient().rpc("reopen_booking", {
      p_booking_id: bookingId, p_minutes: minutes, p_provider_id: providerId || null,
    });
    setBusy(false);
    if (error) { setError(error.message); return; }
    setDone(`Sent. They have until ${new Date(String(data)).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" })} to accept.`);
    router.refresh();
  }

  if (done) return <p className="text-sm font-medium text-green-700" role="status">{done}</p>;

  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-600">
        Nobody accepted this request in time. Send it to a provider again with longer to accept. The patient won&apos;t pay again, and we&apos;ll let them know.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-medium uppercase text-gray-400">
          Provider
          <select value={providerId} onChange={e => setProviderId(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm normal-case text-gray-800">
            {providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium uppercase text-gray-400">
          Time to accept
          <select value={minutes} onChange={e => setMinutes(Number(e.target.value))}
            className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm normal-case text-gray-800">
            {WINDOWS.map(w => <option key={w.minutes} value={w.minutes}>{w.label}</option>)}
          </select>
        </label>
      </div>
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      <button type="button" onClick={reopen} disabled={busy || !providerId} className="btn-primary">
        <RotateCcw size={15} aria-hidden /> {busy ? "Sending…" : "Send to provider again"}
      </button>
    </div>
  );
}
