"use client";
import { useState } from "react";
import { ageBand, ageInMonths, formatAge, isOutOfRange, isRequiredVital, rangeFor, requiredVitalsText, vitalsRule, type AgeBand, type VitalsRule } from "@/lib/vital-ranges";

type VitalsData = {
  bp_systolic: string; bp_diastolic: string;
  pulse_rate: string; pulse_rhythm: string;
  temperature: string; temp_unit: string;
  spo2: string; respiratory_rate: string;
  weight: string; height: string;
};

function FlagIcon() {
  return <span className="text-red-500 ml-1" title="Outside the normal range for this age">⚠</span>;
}

function VitalInput({
  label, field, value, unit, onChange, placeholder, type = "number", min, max, band, rule,
}: {
  label: string; field: string; value: string; unit?: string;
  onChange: (v: string) => void; placeholder?: string;
  type?: string; min?: number; max?: number;
  band: AgeBand; rule: VitalsRule;
}) {
  const flagged = isOutOfRange(field, value, band, unit);
  const range = rangeFor(field, band, unit);
  const required = isRequiredVital(field, rule);
  return (
    <div>
      <label className="text-sm text-muted">
        {label}{required && <span className="text-red-500"> *</span>}
      </label>
      <div className="flex items-center mt-1">
        <input
          type={type}
          min={min} max={max}
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          aria-required={required}
          className={`w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent ${flagged ? "border-red-500 focus:ring-red-400" : "border-line"}`}
        />
        {flagged && <FlagIcon />}
      </div>
      {flagged && range && (
        <p className="text-xs text-red-500 mt-0.5">Outside the normal range for a{/^[aeiou]/.test(band.label) ? "n" : ""} {band.label}: {range.min}–{range.max}</p>
      )}
    </div>
  );
}

export default function Step9Vitals({ value, onChange, dob }: {
  value: Partial<VitalsData>;
  onChange: (v: Partial<VitalsData>) => void;
  /** The patient's date of birth: ranges and required fields depend on age */
  dob?: string | null;
}) {
  const [data, setData] = useState<Partial<VitalsData>>(value ?? { temp_unit: "C", pulse_rhythm: "Regular" });
  const months = ageInMonths(dob);
  const band = ageBand(months);
  const rule = vitalsRule(months);
  const v = { band, rule };
  const placeholderFor = (field: string, adult: string) => {
    const r = rangeFor(field, band);
    return band.child && r ? `e.g. ${Math.round((r.min + r.max) / 2)}` : adult;
  };

  const set = (field: keyof VitalsData, val: string) => {
    const next = { ...data, [field]: val };
    setData(next);
    onChange(next);
  };

  const bmi = (() => {
    const w = parseFloat(data.weight ?? "");
    const h = parseFloat(data.height ?? "");
    if (!w || !h) return null;
    return (w / Math.pow(h / 100, 2)).toFixed(1);
  })();

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-ds-lg font-bold text-navy">Step 9 — Vitals</h2>
        <p className="text-sm text-muted mt-0.5">{requiredVitalsText(rule)} <span className="text-red-500">*</span></p>
        {months !== null && (
          <p className="mt-1.5 inline-block rounded-lg bg-accent-soft px-2.5 py-1 text-xs font-medium text-navy">
            Patient is {formatAge(dob)} old. Readings are checked against the normal range for a{/^[aeiou]/.test(band.label) ? "n" : ""} {band.label}.
          </p>
        )}
      </div>

      {/* Blood Pressure */}
      <div className="card p-4 space-y-2">
        <p className="text-sm font-semibold text-ink">Blood Pressure{rule === "child" && <span className="ml-1 font-normal text-muted">(optional for children)</span>}</p>
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <VitalInput {...v} label="Systolic (mmHg)" field="bp_systolic" value={data.bp_systolic ?? ""} onChange={v => set("bp_systolic", v)} placeholder={placeholderFor("bp_systolic", "e.g. 120")} />
          </div>
          <span className="text-2xl text-line mt-5 font-light">/</span>
          <div className="flex-1">
            <VitalInput {...v} label="Diastolic (mmHg)" field="bp_diastolic" value={data.bp_diastolic ?? ""} onChange={v => set("bp_diastolic", v)} placeholder={placeholderFor("bp_diastolic", "e.g. 80")} />
          </div>
        </div>
      </div>

      {/* Pulse Rate */}
      <div className="card p-4 space-y-3">
        <p className="text-sm font-semibold text-ink">Pulse Rate</p>
        <VitalInput {...v} label="Beats per minute" field="pulse_rate" value={data.pulse_rate ?? ""} onChange={v => set("pulse_rate", v)} placeholder={placeholderFor("pulse_rate", "e.g. 72")} />
        <div>
          <p className="text-xs text-muted mb-1">Rhythm</p>
          <div className="flex gap-2">
            {["Regular", "Irregular"].map(r => (
              <button
                key={r}
                onClick={() => set("pulse_rhythm", r)}
                className={`flex-1 py-2 rounded-lg text-sm font-medium border transition-colors ${data.pulse_rhythm === r ? "bg-accent text-white border-accent" : "border-line text-muted hover:bg-page"}`}
              >{r}</button>
            ))}
          </div>
        </div>
      </div>

      {/* Temperature */}
      <div className="card p-4 space-y-3">
        <p className="text-sm font-semibold text-ink">Temperature</p>
        <div className="flex items-start gap-2">
          <div className="flex-1">
            <VitalInput {...v} label={`Degrees ${data.temp_unit ?? "C"}`} field="temperature" unit={data.temp_unit} value={data.temperature ?? ""} onChange={v => set("temperature", v)} placeholder={data.temp_unit === "F" ? "e.g. 98.6" : "e.g. 37.0"} />
          </div>
          <div className="mt-5">
            <div className="flex gap-1">
              {["C", "F"].map(u => (
                <button
                  key={u}
                  onClick={() => set("temp_unit", u)}
                  className={`w-10 h-10 rounded-lg text-sm font-bold border transition-colors ${data.temp_unit === u ? "bg-accent text-white border-accent" : "border-line text-muted hover:bg-page"}`}
                >°{u}</button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* SpO2 */}
      <div className="card p-4 space-y-2">
        <p className="text-sm font-semibold text-ink">Oxygen Saturation (SpO₂)</p>
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <VitalInput {...v} label="%" field="spo2" value={data.spo2 ?? ""} onChange={v => set("spo2", v)} placeholder="e.g. 98" min={0} max={100} />
          </div>
          <span className="text-muted text-sm mt-5">%</span>
        </div>
      </div>

      {/* Respiratory Rate */}
      <div className="card p-4 space-y-2">
        <p className="text-sm font-semibold text-ink">Respiratory Rate</p>
        <VitalInput {...v} label="Breaths per minute" field="respiratory_rate" value={data.respiratory_rate ?? ""} onChange={v => set("respiratory_rate", v)} placeholder={placeholderFor("respiratory_rate", "e.g. 16")} />
      </div>

      {/* Weight & Height */}
      <div className="card p-4 space-y-3">
        <p className="text-sm font-semibold text-ink">Weight & Height (Optional)</p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-sm text-muted">Weight (kg)</label>
            <input
              type="number" min="0" step="0.1"
              value={data.weight ?? ""}
              onChange={e => set("weight", e.target.value)}
              placeholder="e.g. 70"
              className="mt-1 w-full border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          <div>
            <label className="text-sm text-muted">Height (cm)</label>
            <input
              type="number" min="0" step="0.1"
              value={data.height ?? ""}
              onChange={e => set("height", e.target.value)}
              placeholder="e.g. 170"
              className="mt-1 w-full border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
        </div>
        {bmi && (
          <div className="bg-accent-soft rounded-lg px-3 py-2 text-sm">
            <span className="font-semibold text-navy">BMI: {bmi}</span>
            <span className="text-accent ml-2">
              {parseFloat(bmi) < 18.5 ? "Underweight" : parseFloat(bmi) < 25 ? "Normal weight" : parseFloat(bmi) < 30 ? "Overweight" : "Obese"}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
