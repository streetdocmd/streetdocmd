"use client";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase";

const supabase = createClient();

// Common specialties; the doctor can type any other
const SPECIALTIES = [
  "Paediatrics", "Orthopaedics", "Cardiology", "Obstetrics and Gynaecology", "Dermatology",
  "Ear, Nose and Throat", "Ophthalmology", "Neurology", "Psychiatry", "Endocrinology",
  "Gastroenterology", "Nephrology", "Urology", "General Surgery", "Oncology", "Pulmonology",
];

type Sent = { id: string; specialty: string; urgency: string; reason: string; status: string };

// Refer the patient on to a specialist (migration 088). The patient is told straight
// away and books from My Care; the visit joins this care journey.
export default function SpecialistReferral({ bookingId }: { bookingId: string }) {
  const [sent, setSent] = useState<Sent[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ specialty: "", reason: "", urgency: "routine" as "routine" | "soon" | "urgent", specialistId: "" });
  const [specialists, setSpecialists] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    supabase.from("specialist_referrals").select("id, specialty, urgency, reason, status")
      .eq("referring_booking_id", bookingId).order("created_at", { ascending: true })
      .then(({ data }) => setSent((data ?? []) as Sent[]));
  }, [bookingId]);

  // Specialists in the chosen specialty, if the doctor wants to suggest one
  useEffect(() => {
    const q = form.specialty.trim();
    if (q.length < 3) { setSpecialists([]); return; }
    const t = setTimeout(() => {
      supabase.from("providers").select("id, name")
        .eq("verification_status", "verified").ilike("specialist_field", `%${q}%`).limit(20)
        .then(({ data }) => setSpecialists((data ?? []) as { id: string; name: string }[]));
    }, 300);
    return () => clearTimeout(t);
  }, [form.specialty]);

  async function send() {
    if (busy) return;
    if (!form.specialty.trim() || !form.reason.trim()) { setError("Choose a specialty and say why."); return; }
    setBusy(true);
    setError("");
    const { data, error: err } = await supabase.rpc("create_specialist_referral", {
      p_booking_id: bookingId,
      p_specialty: form.specialty.trim(),
      p_reason: form.reason.trim(),
      p_urgency: form.urgency,
      p_specialist_id: form.specialistId || null,
    });
    setBusy(false);
    if (err || !data) { setError(err?.message?.replace(/^.*?: /, "") || "Couldn't send the referral. Please try again."); return; }
    setSent(s => [...s, { id: data as string, specialty: form.specialty.trim(), urgency: form.urgency, reason: form.reason.trim(), status: "open" }]);
    setForm({ specialty: "", reason: "", urgency: "routine", specialistId: "" });
    setOpen(false);
  }

  return (
    <div className="card p-4 space-y-3">
      <div>
        <p className="text-sm font-semibold text-ink">Refer to a specialist</p>
        <p className="text-xs text-muted">The patient is told straight away and can book a specialist on StreetdocMD from My Care.</p>
      </div>

      {sent.length > 0 && (
        <div className="space-y-2">
          {sent.map(r => (
            <div key={r.id} className="rounded-lg border border-line bg-page px-3 py-2 text-sm">
              <span className={`mr-2 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                r.urgency === "urgent" ? "bg-red-100 text-red-700" : r.urgency === "soon" ? "bg-amber-100 text-amber-700" : "bg-pending-bg text-muted"
              }`}>{r.urgency === "soon" ? "within days" : r.urgency}</span>
              <span className="font-medium text-ink">{r.specialty}</span>
              <p className="mt-0.5 text-xs text-muted">{r.reason}</p>
            </div>
          ))}
        </div>
      )}

      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="text-sm font-medium text-accent hover:underline">
          {sent.length ? "+ Refer to another specialty" : "+ Refer to a specialist"}
        </button>
      ) : (
        <div className="space-y-3 rounded-xl border border-line bg-page p-3">
          <div>
            <label htmlFor="ref-specialty" className="mb-1 block text-xs font-medium text-muted">Specialty *</label>
            <input id="ref-specialty" list="ref-specialties" className="input" placeholder="e.g. Paediatrics"
              value={form.specialty} onChange={e => setForm(f => ({ ...f, specialty: e.target.value, specialistId: "" }))} />
            <datalist id="ref-specialties">
              {SPECIALTIES.map(s => <option key={s} value={s} />)}
            </datalist>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-muted">How soon *</label>
            <div className="flex gap-2">
              {([["routine", "Routine"], ["soon", "Within days"], ["urgent", "Urgent"]] as const).map(([v, l]) => (
                <button key={v} type="button" onClick={() => setForm(f => ({ ...f, urgency: v }))}
                  className={`flex-1 rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
                    form.urgency === v
                      ? v === "urgent" ? "border-red-600 bg-red-600 text-white" : v === "soon" ? "border-amber-500 bg-amber-500 text-white" : "border-teal-600 bg-teal-600 text-white"
                      : "border-line text-muted hover:bg-page"
                  }`}>{l}</button>
              ))}
            </div>
            {form.urgency === "urgent" && (
              <p className="mt-1 text-xs font-medium text-red-600">If this is an emergency, use the hospital referral below instead.</p>
            )}
          </div>

          <div>
            <label htmlFor="ref-reason" className="mb-1 block text-xs font-medium text-muted">Reason *</label>
            <textarea id="ref-reason" rows={2} className="input resize-none" placeholder="What the specialist should look at"
              value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
            <p className="mt-1 text-xs text-muted">The patient sees this, and so does the specialist they book.</p>
          </div>

          {specialists.length > 0 && (
            <div>
              <label htmlFor="ref-specialist" className="mb-1 block text-xs font-medium text-muted">Suggest a specialist (optional)</label>
              <select id="ref-specialist" className="input" value={form.specialistId}
                onChange={e => setForm(f => ({ ...f, specialistId: e.target.value }))}>
                <option value="">Let the patient choose</option>
                {specialists.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}

          {error && <p role="alert" className="text-xs font-semibold text-red-600">{error}</p>}

          <div className="flex gap-2">
            <button type="button" onClick={() => { setOpen(false); setError(""); }} className="btn-secondary flex-1 text-sm">Cancel</button>
            <button type="button" onClick={send} disabled={busy} className="btn-primary flex-1 text-sm">
              {busy ? "Sending…" : "Send referral"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
