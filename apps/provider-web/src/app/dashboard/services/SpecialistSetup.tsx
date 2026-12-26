"use client";
import { useState } from "react";
import { Check, Home, LocateFixed, MapPin, ShieldCheck, Clock } from "lucide-react";
import { createClient } from "@/lib/supabase";
import { formatNaira } from "@streetdocmd/shared";

export interface Clinic {
  clinic_name: string | null;
  clinic_address: string | null;
  clinic_lat: number | null;
  clinic_lng: number | null;
  clinic_verified_at: string | null;
}

interface Offer { id: string; price: number; visit_mode: "home" | "clinic" | null; active: boolean }

const MAX_RATE = 2_000_000;

// Specialist consultations (migration 088). Patients find specialists by specialty under
// "See a specialist". Each specialist chooses one place to see patients for now: their
// clinic (listed once StreetdocMD has checked the venue) or the patient's home.
export default function SpecialistSetup({
  providerId, specialistField, initialOffer, initialClinic,
}: {
  providerId: string;
  specialistField: string;
  initialOffer: Offer | null;
  initialClinic: Clinic;
}) {
  const supabase = createClient();
  const [offer, setOffer] = useState<Offer | null>(initialOffer);
  const [mode, setMode] = useState<"home" | "clinic" | null>(initialOffer?.visit_mode ?? null);
  const [price, setPrice] = useState(initialOffer?.active ? String(Number(initialOffer.price)) : "");
  const [clinic, setClinic] = useState<Clinic>(initialClinic);
  const [clinicForm, setClinicForm] = useState({ name: initialClinic.clinic_name ?? "", address: initialClinic.clinic_address ?? "" });
  const [here, setHere] = useState<{ lat: number; lng: number } | null>(null);
  const [savingClinic, setSavingClinic] = useState(false);
  const [clinicMsg, setClinicMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const live = !!offer?.active;
  const clinicSaved = !!clinic.clinic_address && clinic.clinic_lat != null;
  const clinicDirty = clinicForm.name.trim() !== (clinic.clinic_name ?? "") || clinicForm.address.trim() !== (clinic.clinic_address ?? "") || !!here;

  function useMyLocation() {
    setClinicMsg(null);
    if (!navigator.geolocation) { setClinicMsg({ tone: "bad", text: "Your browser can't share your location. Type the full address instead." }); return; }
    navigator.geolocation.getCurrentPosition(
      pos => { setHere({ lat: pos.coords.latitude, lng: pos.coords.longitude }); setClinicMsg({ tone: "ok", text: "Location captured. Save the clinic to use it." }); },
      () => setClinicMsg({ tone: "bad", text: "Couldn't get your location. Allow location access, or type the full address." }),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  async function saveClinic() {
    if (savingClinic) return;
    setSavingClinic(true);
    setClinicMsg(null);
    const res = await fetch("/api/clinic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clinic_name: clinicForm.name, clinic_address: clinicForm.address, lat: here?.lat, lng: here?.lng }),
    }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setSavingClinic(false);
    if (!res?.ok || !json) { setClinicMsg({ tone: "bad", text: json?.error ?? "Couldn't save the clinic. Check your connection and try again." }); return; }
    setClinic(json);
    setHere(null);
    setClinicMsg({ tone: "ok", text: json.clinic_verified_at ? "Saved." : "Saved. StreetdocMD will check the venue, usually within a working day." });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setMsg(null);
    const raw = price.replace(/[₦,\s]/g, "");
    const n = Number(raw);
    if (!mode) { setMsg({ tone: "bad", text: "Choose where you see patients." }); return; }
    if (!raw || !Number.isInteger(n) || n <= 0) { setMsg({ tone: "bad", text: "Enter your consultation fee in whole naira." }); return; }
    if (n > MAX_RATE) { setMsg({ tone: "bad", text: `Fees above ${formatNaira(MAX_RATE)} aren't accepted. Contact us if you need a higher fee.` }); return; }
    if (mode === "clinic" && !clinicSaved) { setMsg({ tone: "bad", text: "Save your clinic's name and address first." }); return; }

    setSaving(true);
    const now = new Date().toISOString();
    const fields = { price: n, visit_mode: mode, active: true, updated_at: now };
    const result = offer
      ? await supabase.from("provider_services").update(fields).eq("id", offer.id).select("id, price, visit_mode, active").single()
      : await supabase.from("provider_services").insert({
          provider_id: providerId, profession: "doctor", name: "Specialist Consultation",
          service_type: "specialist_consultation", price: n, visit_mode: mode,
        }).select("id, price, visit_mode, active").single();
    setSaving(false);
    if (result.error || !result.data) { setMsg({ tone: "bad", text: "Couldn't save. Check your connection and try again." }); return; }
    setOffer(result.data as Offer);
    setMsg({ tone: "ok", text: "Saved." });
  }

  async function stop() {
    if (!offer || saving) return;
    setSaving(true);
    const { error } = await supabase.from("provider_services")
      .update({ active: false, updated_at: new Date().toISOString() }).eq("id", offer.id);
    setSaving(false);
    if (error) { setMsg({ tone: "bad", text: "Couldn't update. Please try again." }); return; }
    setOffer({ ...offer, active: false });
    setPrice("");
    setMsg({ tone: "ok", text: "You're no longer listed for specialist consultations." });
  }

  const status = !live
    ? { text: "Patients can't book you as a specialist yet", cls: "text-warn" }
    : offer?.visit_mode === "clinic" && !clinic.clinic_verified_at
      ? { text: "Waiting for StreetdocMD to check your clinic", cls: "text-warn" }
      : { text: `Listed under ${specialistField} in "See a specialist"`, cls: "text-success" };

  return (
    <section>
      <h2 className="text-[17px] font-bold text-navy">Specialist consultations</h2>
      <p className="mb-3 mt-0.5 text-ds-sm text-muted">
        Patients looking for a {specialistField} specialist can book you directly, for a time they pick. You have hours, not minutes, to accept.
      </p>

      <form onSubmit={save} className="card space-y-5 p-4">
        <p className={`text-ds-sm font-semibold ${status.cls}`}>{status.text}</p>

        <fieldset>
          <legend className="label">Where do you see patients?</legend>
          <div className="mt-1 grid gap-2 sm:grid-cols-2">
            {([
              ["clinic", MapPin, "At my clinic", "Patients come to you"],
              ["home", Home, "At the patient's home", "You go to them"],
            ] as const).map(([value, Icon, title, sub]) => (
              <label key={value}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border-[1.5px] p-3 ${mode === value ? "border-accent bg-accent-soft" : "border-line"}`}>
                <input type="radio" name="visit-mode" value={value} checked={mode === value}
                  onChange={() => { setMode(value); setMsg(null); }} className="mt-1" />
                <Icon size={18} className="mt-0.5 flex-none text-brand" aria-hidden />
                <span>
                  <b className="block text-ds-sm text-ink">{title}</b>
                  <small className="text-ds-xs text-muted">{sub}</small>
                </span>
              </label>
            ))}
          </div>
          <p className="mt-1.5 text-ds-xs text-muted">Choose one for now.</p>
        </fieldset>

        {mode === "clinic" && (
          <div className="rounded-xl border border-line p-3">
            <div className="flex items-center justify-between gap-2">
              <b className="text-ds-sm text-ink">Your clinic</b>
              {clinicSaved && (clinic.clinic_verified_at
                ? <span className="inline-flex items-center gap-1 text-ds-xs font-bold text-success"><ShieldCheck size={14} aria-hidden /> Checked</span>
                : <span className="inline-flex items-center gap-1 text-ds-xs font-bold text-warn"><Clock size={14} aria-hidden /> Being checked</span>)}
            </div>
            <div className="mt-2 space-y-2.5">
              <div>
                <label htmlFor="clinic-name" className="label">Clinic name</label>
                <input id="clinic-name" className="input" maxLength={120} placeholder="e.g. Lekki Children's Clinic"
                  value={clinicForm.name} onChange={e => setClinicForm(f => ({ ...f, name: e.target.value }))} />
              </div>
              <div>
                <label htmlFor="clinic-address" className="label">Full address</label>
                <textarea id="clinic-address" className="input" rows={2} maxLength={300} placeholder="Street, area, city"
                  value={clinicForm.address} onChange={e => setClinicForm(f => ({ ...f, address: e.target.value }))} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={useMyLocation} className="btn-secondary inline-flex items-center gap-1.5 text-sm">
                  <LocateFixed size={16} aria-hidden /> I&apos;m at the clinic now
                </button>
                <button type="button" onClick={saveClinic} disabled={savingClinic || !clinicDirty} className="btn-primary text-sm">
                  {savingClinic ? "Saving…" : "Save clinic"}
                </button>
              </div>
              {clinicMsg && <p role={clinicMsg.tone === "bad" ? "alert" : undefined} className={`text-ds-sm font-semibold ${clinicMsg.tone === "bad" ? "text-danger" : "text-success"}`}>{clinicMsg.text}</p>}
              <p className="text-ds-xs text-muted">
                Patients only see your clinic once StreetdocMD has checked it. Changing the address means it&apos;s checked again.
              </p>
            </div>
          </div>
        )}

        <div>
          <label htmlFor="specialist-fee" className="label">Consultation fee</label>
          <div className="relative w-40">
            <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-sm text-muted">₦</span>
            <input id="specialist-fee" type="number" inputMode="numeric" min="1" step="1" className="input pl-8"
              placeholder="Your fee" value={price} onChange={e => { setPrice(e.target.value); setMsg(null); }} />
          </div>
          <p className="mt-1 text-ds-xs text-muted">Patients pay this with nothing added. You receive 80 percent.</p>
        </div>

        {msg && (
          <p role={msg.tone === "bad" ? "alert" : undefined} className={`inline-flex items-center gap-1 text-ds-sm font-semibold ${msg.tone === "bad" ? "text-danger" : "text-success"}`}>
            {msg.tone === "ok" && <Check size={16} aria-hidden />} {msg.text}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={saving} className="btn-primary">{saving ? "Saving…" : live ? "Save changes" : "Start taking consultations"}</button>
          {live && <button type="button" onClick={stop} disabled={saving} className="btn-secondary">Stop taking consultations</button>}
        </div>
      </form>
    </section>
  );
}
