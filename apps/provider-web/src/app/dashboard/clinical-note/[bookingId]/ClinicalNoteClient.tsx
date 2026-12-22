"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import { createClient } from "@/lib/supabase";
import Step1PatientBiodata from "@/components/clinical-note/Step1PatientBiodata";
import Step2PresentingComplaints from "@/components/clinical-note/Step2PresentingComplaints";
import Step3ChronicIssues from "@/components/clinical-note/Step3ChronicIssues";
import Step4History from "@/components/clinical-note/Step4History";
import Step5CurrentMedications from "@/components/clinical-note/Step5CurrentMedications";
import Step6SocialHistory from "@/components/clinical-note/Step6SocialHistory";
import Step7Allergies from "@/components/clinical-note/Step7Allergies";
import Step8GeneralExamination from "@/components/clinical-note/Step8GeneralExamination";
import Step9Vitals from "@/components/clinical-note/Step9Vitals";
import Step10SystemicExamination from "@/components/clinical-note/Step10SystemicExamination";
import Step11DiagnosisSearch from "@/components/clinical-note/Step11DiagnosisSearch";
import Step12Interventions from "@/components/clinical-note/Step12Interventions";
import Step13Recommendations from "@/components/clinical-note/Step13Recommendations";
import Step14FollowUp from "@/components/clinical-note/Step14FollowUp";
import SubmissionReview from "@/components/clinical-note/SubmissionReview";
import PreviousNotes from "@/components/clinical-note/PreviousNotes";
import { saveNoteDraft } from "@/lib/note-draft";

const supabase = createClient();

const STEP_LABELS = [
  "Patient", "Complaints", "Chronic", "History",
  "Medications", "Social", "Allergies", "Examination",
  "Vitals", "Systemic", "Diagnosis", "Interventions",
  "Recommendations", "Follow-up"
];

// current_medications_note and allergies_note live in noteData (so
// Step5/Step7 can use the same updateField pattern as every other step)
// but aren't real clinical_notes columns — /api/clinical-note/submit
// already strips them before its own update. Autosave needs the same
// filter: without it, the moment a doctor fills in either field,
// PostgREST rejects the whole update (unknown column), and every
// autosave from that point on silently stops persisting anything.
const VALID_NOTE_COLUMNS = new Set([
  "people_in_attendance", "presenting_complaints", "chronic_issues",
  "history", "social_history", "general_examination", "systemic_examinations",
  "interventions", "recommendations", "follow_up_date", "safeguarding_flag",
]);

export default function ClinicalNoteClient({
  noteId, draft, bookingId, provider, patient, previousNotes, serviceType,
}: {
  noteId: string;
  /** The saved clinical_notes row when resuming, so the form reopens where it was left */
  draft?: Record<string, any> | null;
  bookingId: string;
  provider: { id: string; name: string; credentials?: string; specialty?: string };
  patient: any;
  previousNotes: any[];
  serviceType?: string;
}) {
  const saved = draft?.draft_state ?? {};
  const [step, setStep] = useState<number>(saved.step ?? 1);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [showSaved, setShowSaved] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // All note data keyed by field name matching clinical_notes columns
  const [noteData, setNoteData] = useState<Record<string, any>>({
    people_in_attendance: draft?.people_in_attendance ?? null,
    presenting_complaints: draft?.presenting_complaints ?? null,
    chronic_issues: draft?.chronic_issues ?? null,
    history: draft?.history ?? null,
    social_history: draft?.social_history ?? null,
    general_examination: draft?.general_examination ?? null,
    systemic_examinations: draft?.systemic_examinations ?? null,
    interventions: draft?.interventions ?? null,
    recommendations: draft?.recommendations ?? null,
    follow_up_date: draft?.follow_up_date ?? null,
    safeguarding_flag: draft?.safeguarding_flag ?? false,
    current_medications_note: saved.current_medications_note,
    allergies_note: saved.allergies_note,
  });

  const [vitalsData, setVitalsData] = useState<Record<string, any>>(saved.vitals ?? {});
  const [diagnosesData, setDiagnosesData] = useState<any[]>(saved.diagnoses ?? []);
  // Kept separate from noteData (which is spread directly into a
  // clinical_notes UPDATE on every autosave) — follow_up_type/reason
  // aren't clinical_notes columns, they belong to the follow_ups table.
  const [followUpType, setFollowUpType] = useState<string | undefined>(saved.follow_up_type);
  const [followUpReason, setFollowUpReason] = useState<string | undefined>(saved.follow_up_reason);

  // The strip scrolls sideways on phones: keep the current step in view
  const currentStepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    currentStepRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [step]);

  const noteDataRef = useRef(noteData);
  noteDataRef.current = noteData;
  const vitalsRef = useRef(vitalsData);
  vitalsRef.current = vitalsData;
  const diagnosesRef = useRef(diagnosesData);
  diagnosesRef.current = diagnosesData;
  const draftStateRef = useRef<Record<string, unknown>>({});
  draftStateRef.current = {
    step,
    vitals: vitalsData,
    diagnoses: diagnosesData,
    current_medications_note: noteData.current_medications_note,
    allergies_note: noteData.allergies_note,
    follow_up_type: followUpType,
    follow_up_reason: followUpReason,
  };

  const saveDraft = useCallback(async () => {
    const safeNoteData = Object.fromEntries(
      Object.entries(noteDataRef.current).filter(([k]) => VALID_NOTE_COLUMNS.has(k))
    );
    const ok = await saveNoteDraft(supabase, "clinical_notes", noteId, safeNoteData, draftStateRef.current);
    setSaveFailed(!ok);
    if (ok) {
      setSavedAt(new Date());
      setShowSaved(true);
      setTimeout(() => setShowSaved(false), 2000);
    }
  }, [noteId]);

  // Auto-save every 60 seconds
  useEffect(() => {
    const interval = setInterval(saveDraft, 60000);
    return () => clearInterval(interval);
  }, [saveDraft]);

  const updateField = (field: string, value: any) => {
    setNoteData(prev => ({ ...prev, [field]: value }));
  };

  const goNext = async () => {
    await saveDraft();
    if (step < 14) setStep(s => s + 1);
    else setStep(15); // review step
  };

  const goBack = () => {
    if (step > 1) setStep(s => s - 1);
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch("/api/clinical-note/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          noteId,
          bookingId,
          noteData: noteDataRef.current,
          vitalsData: vitalsRef.current,
          diagnosesData: diagnosesRef.current,
          patientId: patient?.id,
          providerId: provider.id,
          followUpType,
          followUpReason,
        }),
      });
      if (res.ok) {
        window.location.href = "/dashboard?notice=note_submitted";
      } else {
        const body = await res.json().catch(() => ({}));
        setSubmitError(body.error ?? `Submission failed (${res.status}). Please try again.`);
      }
    } catch (e: any) {
      setSubmitError(e?.message ?? "Network error. Please check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const renderStep = () => {
    const props = { patient, noteId, bookingId, provider };
    switch (step) {
      case 1:  return <Step1PatientBiodata {...props} value={noteData.people_in_attendance} onChange={v => updateField("people_in_attendance", v)} />;
      case 2:  return <Step2PresentingComplaints value={noteData.presenting_complaints} onChange={v => updateField("presenting_complaints", v)} />;
      case 3:  return <Step3ChronicIssues patient={patient} value={noteData.chronic_issues} onChange={v => updateField("chronic_issues", v)} />;
      case 4:  return <Step4History patient={patient} value={noteData.history} onChange={v => updateField("history", v)} />;
      case 5:  return <Step5CurrentMedications patient={patient} value={noteData.current_medications_note} onChange={v => updateField("current_medications_note", v)} />;
      case 6:  return <Step6SocialHistory value={noteData.social_history} onChange={v => updateField("social_history", v)} />;
      case 7:  return <Step7Allergies patient={patient} value={noteData.allergies_note} onChange={v => updateField("allergies_note", v)} />;
      case 8:  return <Step8GeneralExamination value={noteData.general_examination} onChange={v => updateField("general_examination", v)} />;
      case 9:  return <Step9Vitals value={vitalsData} onChange={setVitalsData} dob={patient?.dob} />;
      case 10: return <Step10SystemicExamination value={noteData.systemic_examinations} onChange={v => updateField("systemic_examinations", v)} />;
      case 11: return <Step11DiagnosisSearch noteId={noteId} providerId={provider.id} patientId={patient?.id} value={diagnosesData} onChange={setDiagnosesData} />;
      case 12: return <Step12Interventions value={noteData.interventions} onChange={v => updateField("interventions", v)} />;
      case 13: return <Step13Recommendations bookingId={bookingId} patientId={patient?.id ?? ""} providerId={provider.id} serviceType={serviceType} value={noteData.recommendations} onChange={v => updateField("recommendations", v)} />;
      case 14: return <Step14FollowUp noteId={noteId} patientId={patient?.id} value={{ date: noteData.follow_up_date, safeguarding: noteData.safeguarding_flag, type: followUpType as any, reason: followUpReason }} onChange={v => { updateField("follow_up_date", v.date); updateField("safeguarding_flag", v.safeguarding); setFollowUpType(v.type); setFollowUpReason(v.reason); }} />;
      case 15: return <SubmissionReview dob={patient?.dob} noteData={noteData} vitalsData={vitalsData} diagnosesData={diagnosesData} onSubmit={handleSubmit} submitting={submitting} submitError={submitError} onBack={() => setStep(14)} />;
    }
  };

  return (
    <div className="min-h-screen bg-page flex flex-col">
      {/* Fixed Header */}
      <div className="bg-white border-b border-line px-4 py-3 sticky top-0 z-10">
        <div className="max-w-3xl mx-auto flex items-center justify-between">
          <div>
            <p className="text-xs text-muted">Patient</p>
            <p className="font-semibold text-ink">{patient?.name ?? "Unknown Patient"}</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-muted font-mono">{bookingId.slice(0, 8).toUpperCase()}</p>
            {showSaved && <p className="text-xs text-green-600 transition-opacity">Draft saved</p>}
            {saveFailed && <p role="alert" className="text-xs font-semibold text-red-600">Draft not saved. Check your connection and try again.</p>}
          </div>
        </div>

        {/* Step Progress Bar */}
        {step <= 14 && (
          <div className="max-w-3xl mx-auto mt-3">
            <div className="flex items-start gap-1 overflow-x-auto pb-1">
              {STEP_LABELS.map((label, i) => {
                const n = i + 1;
                const isComplete = n < step;
                const isCurrent = n === step;
                return (
                  <button
                    key={n}
                    ref={isCurrent ? currentStepRef : undefined}
                    aria-current={isCurrent ? "step" : undefined}
                    onClick={() => n < step && setStep(n)}
                    className={`flex flex-none flex-col items-center min-w-[3.2rem] px-0.5 group ${n < step ? "cursor-pointer" : "cursor-default"}`}
                  >
                    <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold transition-colors
                      ${isComplete ? "bg-green-500 text-white" : isCurrent ? "bg-accent text-white" : "bg-line text-muted"}`}>
                      {isComplete ? "✓" : n}
                    </div>
                    <span className={`text-[9px] mt-0.5 leading-tight text-center whitespace-nowrap
                      ${isComplete ? "text-green-600" : isCurrent ? "text-accent font-semibold" : "text-muted"}`}>
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-1.5 h-1 bg-line rounded-full">
              <div
                className="h-1 bg-green-500 rounded-full transition-all duration-500"
                style={{ width: `${((step - 1) / 14) * 100}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Previous Notes accordion (above step 1) */}
      {step === 1 && previousNotes.length > 0 && (
        <div className="max-w-3xl mx-auto w-full px-4 mt-4">
          <PreviousNotes notes={previousNotes} />
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 max-w-3xl mx-auto w-full px-4 py-4">
        {renderStep()}
      </div>

      {/* Bottom Nav */}
      {step <= 14 && (
        <div className="sticky bottom-0 bg-white border-t border-line px-4 py-3">
          <div className="max-w-3xl mx-auto flex gap-3">
            {step > 1 && (
              <button onClick={goBack} className="flex-1 py-3 rounded-xl border border-line text-ink font-semibold hover:bg-page transition-colors">
                ← Back
              </button>
            )}
            <button onClick={saveDraft} className="px-4 py-3 rounded-xl border border-teal-200 text-teal-700 font-medium hover:bg-teal-50 transition-colors text-sm">
              Save Draft
            </button>
            <button onClick={goNext} className="flex-1 py-3 rounded-xl bg-accent text-white font-semibold hover:bg-accent-hover transition-colors">
              {step === 14 ? "Review & Submit →" : "Next →"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
