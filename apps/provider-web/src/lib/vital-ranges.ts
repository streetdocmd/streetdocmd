// Normal vital sign ranges by age, and which vitals a visit note needs.
//
// Children run higher heart and breathing rates and lower blood pressure than
// adults, so one adult range flagged most healthy children (feedback from a
// paediatrician). Ranges for children are the awake values from the American
// Heart Association's PALS reference tables (2020); adults keep the ranges the
// note used before.
//
// Blood pressure isn't checked at every children's visit, so for children
// under 16 the note needs heart rate and breathing rate instead of blood
// pressure and heart rate.

export type Range = { min: number; max: number };
export type AgeBand = {
  key: string;
  label: string;
  child: boolean;
  pulse: Range;
  respiratory: Range;
  systolic: Range;
  diastolic: Range;
};

const BANDS: (AgeBand & { underMonths: number })[] = [
  { underMonths: 1, key: "neonate", label: "newborn (under 1 month)", child: true,
    pulse: { min: 100, max: 205 }, respiratory: { min: 30, max: 53 }, systolic: { min: 67, max: 84 }, diastolic: { min: 35, max: 53 } },
  { underMonths: 12, key: "infant", label: "infant (1–11 months)", child: true,
    pulse: { min: 100, max: 180 }, respiratory: { min: 30, max: 53 }, systolic: { min: 72, max: 104 }, diastolic: { min: 37, max: 56 } },
  { underMonths: 36, key: "toddler", label: "toddler (1–2 years)", child: true,
    pulse: { min: 98, max: 140 }, respiratory: { min: 22, max: 37 }, systolic: { min: 86, max: 106 }, diastolic: { min: 42, max: 63 } },
  { underMonths: 72, key: "preschool", label: "preschool child (3–5 years)", child: true,
    pulse: { min: 80, max: 120 }, respiratory: { min: 20, max: 28 }, systolic: { min: 89, max: 112 }, diastolic: { min: 46, max: 72 } },
  { underMonths: 120, key: "school", label: "school-age child (6–9 years)", child: true,
    pulse: { min: 75, max: 118 }, respiratory: { min: 18, max: 25 }, systolic: { min: 97, max: 115 }, diastolic: { min: 57, max: 76 } },
  { underMonths: 144, key: "preteen", label: "child (10–11 years)", child: true,
    pulse: { min: 75, max: 118 }, respiratory: { min: 18, max: 25 }, systolic: { min: 102, max: 120 }, diastolic: { min: 61, max: 80 } },
  { underMonths: 192, key: "adolescent", label: "adolescent (12–15 years)", child: true,
    pulse: { min: 60, max: 100 }, respiratory: { min: 12, max: 20 }, systolic: { min: 110, max: 131 }, diastolic: { min: 64, max: 83 } },
  { underMonths: Infinity, key: "adult", label: "adult", child: false,
    pulse: { min: 60, max: 100 }, respiratory: { min: 12, max: 20 }, systolic: { min: 90, max: 140 }, diastolic: { min: 60, max: 90 } },
];

const ADULT = BANDS[BANDS.length - 1];

/** Whole months since birth, or null when the date of birth isn't known. */
export function ageInMonths(dob: string | null | undefined, at: Date = new Date()): number | null {
  if (!dob) return null;
  const d = new Date(dob);
  if (isNaN(d.getTime()) || d > at) return null;
  let months = (at.getFullYear() - d.getFullYear()) * 12 + (at.getMonth() - d.getMonth());
  if (at.getDate() < d.getDate()) months--;
  return Math.max(0, months);
}

/** "3 weeks", "8 months", "2 yrs" */
export function formatAge(dob: string | null | undefined): string {
  const m = ageInMonths(dob);
  if (m === null) return "Unknown";
  if (m < 1) {
    const days = Math.floor((Date.now() - new Date(dob!).getTime()) / 86_400_000);
    return days < 14 ? `${days} day${days === 1 ? "" : "s"}` : `${Math.floor(days / 7)} weeks`;
  }
  if (m < 24) return `${m} month${m === 1 ? "" : "s"}`;
  return `${Math.floor(m / 12)} yrs`;
}

/** The band for this age; adults when the age isn't known. */
export function ageBand(months: number | null): AgeBand {
  if (months === null) return ADULT;
  return BANDS.find(b => months < b.underMonths) ?? ADULT;
}

/** The normal range for a vital at this age, or null for one without a range. */
export function rangeFor(field: string, band: AgeBand, unit?: string): Range | null {
  switch (field) {
    case "pulse_rate": return band.pulse;
    case "respiratory_rate": return band.respiratory;
    case "bp_systolic": return band.systolic;
    case "bp_diastolic": return band.diastolic;
    case "temperature": return unit === "F" ? { min: 96.8, max: 99.5 } : { min: 36.0, max: 37.5 };
    case "spo2": return { min: 94, max: 100 };
  }
  return null;
}

export function isOutOfRange(field: string, value: string, band: AgeBand, unit?: string): boolean {
  const n = parseFloat(value);
  const r = rangeFor(field, band, unit);
  if (isNaN(n) || !r) return false;
  return n < r.min || n > r.max;
}

/**
 * Which vitals the note needs, by age:
 *   children   heart rate and breathing rate (blood pressure optional)
 *   adults     blood pressure and heart rate
 *   unknown    heart rate, plus blood pressure or breathing rate
 */
export type VitalsRule = "child" | "adult" | "unknown";

export function vitalsRule(months: number | null): VitalsRule {
  if (months === null) return "unknown";
  return ageBand(months).child ? "child" : "adult";
}

export function requiredVitalsText(rule: VitalsRule): string {
  if (rule === "child") return "Heart rate and respiratory rate are required. Blood pressure is optional for children.";
  if (rule === "adult") return "Blood pressure and pulse rate are required.";
  return "Pulse rate is required, plus blood pressure or respiratory rate (the patient's age isn't recorded).";
}

export function vitalsComplete(v: Record<string, any>, rule: VitalsRule): boolean {
  const bp = !!(v.bp_systolic && v.bp_diastolic);
  if (rule === "child") return !!(v.pulse_rate && v.respiratory_rate);
  if (rule === "adult") return bp && !!v.pulse_rate;
  return !!v.pulse_rate && (bp || !!v.respiratory_rate);
}

/** Which fields carry a required marker. */
export function isRequiredVital(field: string, rule: VitalsRule): boolean {
  if (field === "pulse_rate") return true;
  if (field === "respiratory_rate") return rule === "child";
  if (field === "bp_systolic" || field === "bp_diastolic") return rule === "adult";
  return false;
}
