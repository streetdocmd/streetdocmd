"use client";
import { ageInMonths, vitalsComplete, vitalsRule } from "@/lib/vital-ranges";

type Props = {
  noteData: Record<string, any>;
  vitalsData: Record<string, any>;
  diagnosesData: any[];
  onSubmit: () => void;
  submitting: boolean;
  submitError?: string | null;
  onBack: () => void;
  /** The patient's date of birth: which vitals are required depends on age */
  dob?: string | null;
};

type SectionCheck = { label: string; complete: boolean; required: boolean };

function checkComplete(noteData: Record<string, any>, vitalsData: Record<string, any>, diagnosesData: any[], dob?: string | null): SectionCheck[] {
  return [
    { label: "Patient Biodata & Attendance", complete: !!(noteData.people_in_attendance?.selected?.length), required: true },
    { label: "Presenting Complaints", complete: !!(noteData.presenting_complaints?.length && noteData.presenting_complaints[0]?.description), required: true },
    { label: "Chronic Issues", complete: !!(noteData.chronic_issues), required: false },
    { label: "History", complete: !!(noteData.history && Object.values(noteData.history).some(v => v)), required: false },
    { label: "Current Medications", complete: !!(noteData.current_medications_note?.length), required: false },
    { label: "Social History", complete: !!(noteData.social_history && Object.values(noteData.social_history).some(v => v)), required: false },
    { label: "Allergies", complete: !!(noteData.allergies_note), required: false },
    { label: "General Examination", complete: !!(noteData.general_examination?.selected?.length), required: false },
    { label: "Vitals", complete: vitalsComplete(vitalsData, vitalsRule(ageInMonths(dob))), required: true },
    { label: "Systemic Examination", complete: !!(noteData.systemic_examinations && Object.keys(noteData.systemic_examinations).length > 0), required: false },
    { label: "Diagnosis", complete: !!(diagnosesData.length > 0 && diagnosesData[0]?.clinical_description), required: true },
    { label: "Interventions", complete: !!(noteData.interventions && Object.values(noteData.interventions).some(v => v)), required: false },
    { label: "Recommendations", complete: !!(noteData.recommendations && Object.values(noteData.recommendations).some(v => v)), required: true },
    { label: "Follow-up Date", complete: !!(noteData.follow_up_date), required: false },
  ];
}

export default function SubmissionReview({ noteData, vitalsData, diagnosesData, onSubmit, submitting, submitError, onBack, dob }: Props) {
  const sections = checkComplete(noteData, vitalsData, diagnosesData, dob);
  const requiredMissing = sections.filter(s => s.required && !s.complete);
  const canSubmit = requiredMissing.length === 0;

  return (
    <div className="space-y-4 pb-20">
      <div>
        <h2 className="text-ds-lg font-bold text-navy">Review & Submit</h2>
        <p className="text-sm text-muted mt-0.5">Check that all required sections are complete before submitting</p>
      </div>

      {/* Section checklist */}
      <div className="card overflow-hidden">
        {sections.map((s, i) => (
          <div key={i} className={`flex items-center justify-between px-4 py-3 border-b border-line last:border-0 ${s.required && !s.complete ? "bg-red-50" : ""}`}>
            <div className="flex items-center gap-2">
              <span className={`text-sm ${s.required && !s.complete ? "text-red-700 font-medium" : "text-ink"}`}>
                {i + 1}. {s.label}
              </span>
              {s.required && <span className="text-xs text-red-500 font-medium">Required</span>}
            </div>
            <span className={`text-base ${s.complete ? "text-green-500" : "text-line"}`}>
              {s.complete ? "✓" : "✗"}
            </span>
          </div>
        ))}
      </div>

      {/* Summary of key data */}
      {diagnosesData.length > 0 && (
        <div className="card p-4 space-y-2">
          <p className="text-sm font-semibold text-ink">Diagnoses</p>
          {diagnosesData.map((d, i) => (
            <div key={i} className="text-sm text-muted">
              <span className={`text-xs px-1.5 py-0.5 rounded font-medium mr-2 ${i === 0 ? "bg-green-100 text-green-700" : "bg-pending-bg text-muted"}`}>
                {i === 0 ? "Primary" : "Secondary"}
              </span>
              {d.clinical_description}
              {d.icd10_code && d.icd10_code !== "Uncodified" && <span className="text-muted ml-1">({d.icd10_code})</span>}
            </div>
          ))}
        </div>
      )}

      {vitalsData.bp_systolic && (
        <div className="card p-4 space-y-1">
          <p className="text-sm font-semibold text-ink">Vitals Summary</p>
          <p className="text-sm text-muted">BP: {vitalsData.bp_systolic}/{vitalsData.bp_diastolic} mmHg · PR: {vitalsData.pulse_rate} bpm {vitalsData.pulse_rhythm}</p>
          {vitalsData.temperature && <p className="text-sm text-muted">Temp: {vitalsData.temperature}°{vitalsData.temp_unit} · SpO₂: {vitalsData.spo2}%</p>}
        </div>
      )}

      {/* Submit */}
      <div className="space-y-3">
        {!canSubmit && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4">
            <p className="text-sm font-semibold text-red-700 mb-1">Please complete required sections:</p>
            <ul className="text-sm text-red-600 space-y-0.5">
              {requiredMissing.map(s => <li key={s.label}>• {s.label}</li>)}
            </ul>
          </div>
        )}

        <button
          onClick={onBack}
          className="w-full py-3 rounded-xl border border-line text-ink font-semibold hover:bg-page transition-colors"
        >
          ← Back to Step 14
        </button>

        {submitError && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-3">
            <p className="text-sm text-red-700 font-medium">Submission failed: {submitError}</p>
          </div>
        )}

        <button
          onClick={onSubmit}
          disabled={!canSubmit || submitting}
          className="w-full bg-green-600 text-white py-4 rounded-xl text-lg font-semibold hover:bg-green-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {submitting ? "Submitting..." : "Submit Clinical Note"}
        </button>

        <p className="text-xs text-center text-muted">
          Once submitted, this note is locked and cannot be edited without admin approval.
        </p>
      </div>
    </div>
  );
}
