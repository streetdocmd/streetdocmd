"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Clock } from "lucide-react";
import { createClient } from "@/lib/supabase";

const OPTIONS = [
  { minutes: 15, label: "+15 min" },
  { minutes: 60, label: "+1 hour" },
  { minutes: 240, label: "+4 hours" },
];

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" });

/**
 * Pushes back the deadline for one request that's waiting on a provider
 * (kind "booking") or a lab (kind "lab_order"), so it doesn't move on to the
 * next one. Migration 083; admins can give up to 24 hours in total.
 */
export default function GiveMoreTime({ kind, id, deadline }: { kind: "booking" | "lab_order"; id: string; deadline: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(deadline);

  async function extend(minutes: number) {
    setBusy(minutes);
    setError("");
    const { data, error } = await createClient().rpc("give_more_time", { p_kind: kind, p_id: id, p_minutes: minutes });
    setBusy(null);
    if (error) { setError(error.message); return; }
    setUntil(String(data));
    setOpen(false);
    router.refresh();
  }

  return (
    <div className="mt-1.5 text-xs">
      <span className="inline-flex items-center gap-1 text-gray-500">
        <Clock size={12} aria-hidden /> Answer by {time(until)}
      </span>
      {open ? (
        <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {OPTIONS.map(o => (
            <button key={o.minutes} type="button" onClick={() => extend(o.minutes)} disabled={busy !== null}
              className="rounded-md border border-gray-200 bg-white px-2 py-1 font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
              {busy === o.minutes ? "Adding…" : o.label}
            </button>
          ))}
          <button type="button" onClick={() => setOpen(false)} className="px-1 text-gray-400 hover:text-gray-600">Cancel</button>
        </span>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="ml-2 font-semibold text-blue-brand hover:underline">
          Give more time
        </button>
      )}
      {error && <span className="mt-1 block text-red-600" role="alert">{error}</span>}
    </div>
  );
}
