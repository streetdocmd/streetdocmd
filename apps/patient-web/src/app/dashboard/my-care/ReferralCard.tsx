"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { UserRound } from "lucide-react";
import { Button, Pill, useDialog } from "@/components/ds";
import { createClient } from "@/lib/supabase";

export interface Referral {
  id: string;
  specialty: string;
  reason: string;
  urgency: "routine" | "soon" | "urgent";
  created_at: string;
  referrer: string | null;
  forName: string | null;
  /** Set once a consultation is booked from this referral */
  booked: { id: string; status: string; specialist: string | null } | null;
}

// A specialist referral from one of the patient's visits (migration 088)
export default function ReferralCard({ referral: r }: { referral: Referral }) {
  const router = useRouter();
  const dialog = useDialog();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function close() {
    const note = await dialog.prompt({
      title: "Close this referral?",
      message: `Do this if you've already seen a ${r.specialty} specialist elsewhere, or no longer need to.`,
      label: "Anything your care team should know? (optional)",
      multiline: true,
      confirmLabel: "Close referral",
    });
    if (note === null) return;
    setBusy(true);
    setError("");
    const { error: err } = await createClient().rpc("close_specialist_referral", { p_id: r.id, p_note: note || null });
    setBusy(false);
    if (err) { setError("Couldn't close the referral. Please try again."); return; }
    router.refresh();
  }

  const bookHref = `/dashboard/book/specialist?specialty=${encodeURIComponent(r.specialty)}&referral=${r.id}`;

  return (
    <div className="flex gap-3">
      <span className="grid h-10 w-10 flex-none place-items-center rounded-[13px] bg-sky text-brand">
        <UserRound size={20} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <b className="text-ds-sm text-ink">{r.specialty}</b>
          {r.urgency === "urgent" && <Pill tone="bad">Urgent</Pill>}
          {r.urgency === "soon" && <Pill tone="warn">Within days</Pill>}
          {r.booked && <Pill tone="ok">Booked</Pill>}
        </div>
        <p className="mt-0.5 text-ds-xs text-muted">
          {r.referrer ? `From ${r.referrer}` : "From your doctor"}
          {r.forName ? ` · for ${r.forName}` : ""}
          {" · "}{new Date(r.created_at).toLocaleDateString("en-NG", { day: "numeric", month: "short" })}
        </p>
        <p className="mt-1 text-ds-sm text-ink">{r.reason}</p>
        {error && <p role="alert" className="mt-2 text-ds-sm font-semibold text-danger">{error}</p>}
        {r.booked ? (
          <Button href={`/dashboard/book/tracking/${r.booked.id}`} variant="secondary" size="sm" className="mt-3">
            View consultation{r.booked.specialist ? ` with ${r.booked.specialist}` : ""}
          </Button>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button href={bookHref} size="sm">Book a {r.specialty} specialist</Button>
            <Button variant="ghost" size="sm" onClick={close} disabled={busy}>
              {busy ? "Closing…" : "I've sorted this"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
