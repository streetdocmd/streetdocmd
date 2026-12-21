"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase";
import { Button } from "@/components/ds";

/**
 * Lets the patient wait longer for the provider or lab they're waiting on,
 * instead of the request moving on to the next one. Migration 083: up to
 * 4 hours in total from when that provider or lab was asked.
 */
export default function GiveMoreTime({ kind, id, onExtended }: {
  kind: "booking" | "lab_order";
  id: string;
  onExtended?: (deadline: string) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");

  async function extend(minutes: number) {
    setBusy(minutes);
    setError("");
    const { data, error } = await createClient().rpc("give_more_time", { p_kind: kind, p_id: id, p_minutes: minutes });
    setBusy(null);
    if (error) {
      setError(error.message || "Couldn't add more time. Try again.");
      return;
    }
    onExtended?.(String(data));
    router.refresh();
  }

  return (
    <div>
      <div className="flex justify-center gap-2">
        <Button variant="secondary" size="sm" onClick={() => extend(15)} disabled={busy !== null}>
          {busy === 15 ? "Adding…" : "Wait 15 more minutes"}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => extend(60)} disabled={busy !== null}>
          {busy === 60 ? "Adding…" : "Wait 1 more hour"}
        </Button>
      </div>
      {error && <p className="mt-2 text-center text-ds-sm font-semibold text-danger" role="alert">{error}</p>}
    </div>
  );
}
