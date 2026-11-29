import { redirect } from "next/navigation";
import { createServerSupabase, createAdminSupabase } from "@/lib/supabase-server";
import { Notice } from "@/components/ds";
import { bookedByLine, familyMemberFor, seenPatient } from "@/lib/visit-patient";
import NursingEncounterClient from "./NursingEncounterClient";
import NursingEncounterView from "./NursingEncounterView";

export default async function NursingNotePage({ params }: { params: { bookingId: string } }) {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: provider } = await supabase
    .from("providers")
    .select("id, name, credentials, specialty, profession")
    .eq("user_id", user.id)
    .single();

  // A nursing encounter is a nurse-only capability — a doctor/physio
  // provider does not get this workflow even if they somehow reach the URL.
  if (!provider || provider.profession !== "nurse") redirect("/dashboard");

  const { data: booking } = await supabase
    .from("bookings")
    .select("id, service_type, status, patient_id, family_member_id, patient:users!patient_id(id, name, dob, gender, blood_group, known_conditions, current_medications, allergies)")
    .eq("id", params.bookingId)
    .eq("provider_id", provider.id)
    .single();

  if (!booking) redirect("/dashboard");

  // Booked for a family member: the notes are about them, so show their own
  // details (never the account holder's) and say who booked
  const member = await familyMemberFor(createAdminSupabase(), (booking as any).family_member_id);
  const bookedBy = bookedByLine((booking.patient as any)?.name, member);
  (booking as any).patient = seenPatient(booking.patient as any, member);

  // Look up ANY existing encounter for this booking, regardless of status —
  // not just 'draft'. Filtering to status='draft' alone meant a submitted
  // encounter was never found again, so every "View Note" click created a
  // brand-new blank row instead of showing what was actually submitted.
  const { data: existingEncounter } = await supabase
    .from("nursing_encounters")
    .select("*")
    .eq("booking_id", params.bookingId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingEncounter?.status === "submitted") {
    return (
      <>
      {bookedBy && (
        <Notice tone="info" className="mx-auto mb-3 max-w-3xl" title={`This visit is for ${(booking as any).patient?.name}`}>
          {bookedBy}. Everything you record here goes on {(booking as any).patient?.name}&apos;s record.
        </Notice>
      )}
      <NursingEncounterView encounter={existingEncounter} patient={booking.patient as any} />
      </>
    );
  }

  let encounterId = existingEncounter?.id;
  if (!encounterId) {
    const { data: newEncounter } = await supabase
      .from("nursing_encounters")
      .insert({ booking_id: params.bookingId, patient_id: booking.patient_id, provider_id: provider.id })
      .select("id")
      .single();
    encounterId = newEncounter?.id;
  }

  if (!encounterId) redirect("/dashboard");

  return (
    <>
      {bookedBy && (
        <Notice tone="info" className="mx-auto mb-3 max-w-3xl" title={`This visit is for ${(booking as any).patient?.name}`}>
          {bookedBy}. Everything you record here goes on {(booking as any).patient?.name}&apos;s record.
        </Notice>
      )}
    <NursingEncounterClient
      encounterId={encounterId}
      draft={existingEncounter}
      bookingId={params.bookingId}
      provider={provider as any}
      patient={booking.patient as any}
    />
    </>
  );
}
