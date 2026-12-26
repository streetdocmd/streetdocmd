"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Navigation, Phone } from "lucide-react";
import { createClient } from "@/lib/supabase";
import { getEncounterRoute, type Profession } from "@streetdocmd/shared";
import { Button, useDialog } from "@/components/ds";

// ─── Types ────────────────────────────────────────────────────────────────────

type BookingStatus = "accepted" | "en_route" | "arrived" | "in_progress" | "completed";

// The visit's stages, as the design's step bar shows them
const STAGES: { status: BookingStatus; label: string; action: string }[] = [
  { status: "accepted",    label: "Accepted",   action: "I'm on my way" },
  { status: "en_route",    label: "On the way", action: "I've arrived" },
  { status: "arrived",     label: "Arrived",    action: "Start visit notes" },
  { status: "in_progress", label: "Visit",      action: "Continue visit notes" },
  { status: "completed",   label: "Complete",   action: "" },
];

const NEXT_STATUS: Partial<Record<BookingStatus, BookingStatus>> = {
  accepted:    "en_route",
  en_route:    "arrived",
  arrived:     "in_progress",
  in_progress: "completed",
};

const STATUS_FIELD: Partial<Record<BookingStatus, string>> = {
  arrived:   "arrived_at",
  completed: "completed_at",
};

// A clinic consultation (migration 088): the patient comes to the specialist,
// so there's no "on the way" step
const CLINIC_STAGES: { status: BookingStatus; label: string; action: string }[] = [
  { status: "accepted",    label: "Confirmed",       action: "Patient has arrived" },
  { status: "arrived",     label: "Patient arrived", action: "Start visit notes" },
  { status: "in_progress", label: "Consultation",    action: "Continue visit notes" },
  { status: "completed",   label: "Complete",        action: "" },
];

// ─── Component ────────────────────────────────────────────────────────────────

export default function ActiveBookingClient({
  bookingId,
  currentStatus,
  patientPhone,
  profession,
  directionsUrl,
  seenFor,
  atClinic = false,
}: {
  /** The patient comes to the specialist's clinic */
  atClinic?: boolean;
  bookingId: string;
  currentStatus: BookingStatus;
  patientPhone: string;
  patientId: string;
  providerId: string;
  profession: Profession;
  /** Maps link to the patient's address */
  directionsUrl: string | null;
  /** Set when the visit was booked for someone else (a family member) */
  seenFor?: { name: string; bookedBy: string; bookedByPhone: string | null } | null;
}) {
  const router = useRouter();
  const supabase = createClient();
  const encounterHref = getEncounterRoute(profession, bookingId);

  const [status, setStatus]   = useState<BookingStatus>(currentStatus);
  const [loading, setLoading] = useState(false);
  const dialog = useDialog();
  // Visits booked for someone else: the provider confirms who they're
  // seeing before the visit starts (once per visit, on this device)
  const confirmKey = `sdm-confirmed-patient-${bookingId}`;
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    try { if (sessionStorage.getItem(confirmKey) === "1") setConfirmed(true); } catch {}
  }, [confirmKey]);

  async function confirmPatient() {
    if (!seenFor || confirmed) return true;
    const ok = await dialog.confirm({
      title: `Is this ${seenFor.name}?`,
      message: (
        <>
          This visit was booked by <b>{seenFor.bookedBy}</b> for <b>{seenFor.name}</b>.
          Before you start, ask the patient their full name and check it matches. Your notes become {seenFor.name}&apos;s record.
        </>
      ),
      confirmLabel: `Yes, I'm seeing ${seenFor.name}`,
      cancelLabel: "Not the right person",
    });
    if (ok) {
      setConfirmed(true);
      try { sessionStorage.setItem(confirmKey, "1"); } catch {}
      return true;
    }
    await dialog.alert({
      title: "Don't start the visit yet",
      message: (
        <>
          Call {seenFor.bookedBy}{seenFor.bookedByPhone ? <> on <b>{seenFor.bookedByPhone}</b></> : null} to confirm who the visit is for.
          If it&apos;s for someone else, contact StreetdocMD support before you begin.
        </>
      ),
    });
    return false;
  }

  async function startNotes() {
    if (await confirmPatient()) router.push(encounterHref);
  }

  const stages     = atClinic ? CLINIC_STAGES : STAGES;
  const stageIndex = Math.max(0, stages.findIndex(s => s.status === status));
  const stage      = stages[stageIndex];
  const nextStatus = atClinic && (status === "accepted" || status === "en_route") ? "arrived" : NEXT_STATUS[status];

  // ─── Advance (non-completion status transitions) ──────────────────────────
  // "arrived" hands off to the clinical note wizard, which is what actually
  // takes the visit through to "completed" (see api/clinical-note/submit).
  async function advance() {
    if (!nextStatus) return;
    if (nextStatus === "arrived" && !(await confirmPatient())) return;

    setLoading(true);
    const now    = new Date().toISOString();
    const update: Record<string, string> = { status: nextStatus };
    const field  = STATUS_FIELD[nextStatus];
    if (field) update[field] = now;
    await supabase.from("bookings").update(update).eq("id", bookingId);

    if (nextStatus === "arrived") {
      router.push(encounterHref);
      return;
    }

    setStatus(nextStatus);
    setLoading(false);
  }

  return (
    <>
      {/* Step bar */}
      <div className="-mt-1">
        <div className="flex gap-1.5" aria-hidden>
          {stages.map((s, i) => (
            <span key={s.status} className={`h-[5px] flex-1 rounded ${i <= stageIndex ? "bg-teal-deep" : "bg-line"}`} />
          ))}
        </div>
        <div className="mt-2 flex items-center justify-between">
          <span className="text-ds-sm text-muted">Step {stageIndex + 1} of {stages.length}</span>
          <b className="text-ds-sm text-navy">{stage.label}</b>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <Button variant="secondary" href={`tel:${patientPhone}`}><Phone size={18} aria-hidden /> Call</Button>
        {atClinic
          ? <Button variant="secondary" disabled><Navigation size={18} aria-hidden /> At your clinic</Button>
          : directionsUrl
          ? <Button variant="secondary" href={directionsUrl} target="_blank" rel="noopener noreferrer"><Navigation size={18} aria-hidden /> Directions</Button>
          : <Button variant="secondary" disabled><Navigation size={18} aria-hidden /> Directions</Button>}
      </div>

      {status !== "completed" && (
        <div className="sticky bottom-[76px] z-20 rounded-ds-lg border border-line bg-surface/95 p-3.5 shadow-ds backdrop-blur md:bottom-4">
          {status === "arrived" || status === "in_progress" ? (
            status === "arrived" && seenFor && !confirmed
              ? <Button block onClick={startNotes}>{stage.action}</Button>
              : <Button href={encounterHref} block>{stage.action}</Button>
          ) : nextStatus ? (
            <Button block onClick={advance} disabled={loading}>{loading ? "Updating…" : stage.action}</Button>
          ) : null}
          <p className="mt-2 text-center text-ds-xs text-muted">Notes save as you go and become the patient&apos;s visit record.</p>
        </div>
      )}
    </>
  );
}
