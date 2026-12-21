"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase";
import { Button } from "@/components/ds";

export default function ProviderDeclinedActions({ bookingId }: { bookingId: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [askingAgain, setAskingAgain] = useState<number | null>(null);
  const [error, setError] = useState("");

  async function searchNearest() {
    setLoading(true);
    setError("");
    const supabase = createClient();
    const { error } = await supabase.rpc("retry_dispatch_broad", { p_booking_id: bookingId });
    setLoading(false);
    if (error) { setError(error.message); return; }
    router.refresh();
  }

  // Send the same request to the same provider, with longer to accept (migration 084)
  async function askAgain(minutes: number) {
    setAskingAgain(minutes);
    setError("");
    const { error } = await createClient().rpc("reopen_booking", { p_booking_id: bookingId, p_minutes: minutes });
    setAskingAgain(null);
    if (error) { setError(error.message); return; }
    router.push(`/dashboard/book/finding/${bookingId}`);
    router.refresh();
  }

  return (
    <div className="mt-3 space-y-2">
      {error && <p className="text-ds-xs font-semibold text-danger">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button href={`/dashboard/book/preferred-provider?retarget=${bookingId}`} size="sm">
          Choose another provider
        </Button>
        <Button variant="secondary" onClick={searchNearest} disabled={loading} size="sm">
          {loading ? "Searching…" : "Search nearest available"}
        </Button>
      </div>
      <div className="rounded-ds border border-line bg-surface p-3">
        <p className="text-ds-sm font-semibold text-ink">Ask the same provider again</p>
        <p className="mt-0.5 text-ds-xs text-muted">If they missed your request, send it again and give them longer to accept. You won&apos;t pay again.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="secondary" size="xs" onClick={() => askAgain(60)} disabled={askingAgain !== null}>
            {askingAgain === 60 ? "Sending…" : "Wait up to 1 hour"}
          </Button>
          <Button variant="secondary" size="xs" onClick={() => askAgain(240)} disabled={askingAgain !== null}>
            {askingAgain === 240 ? "Sending…" : "Wait up to 4 hours"}
          </Button>
        </div>
      </div>
    </div>
  );
}
