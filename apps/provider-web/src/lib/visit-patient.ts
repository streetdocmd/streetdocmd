// Visits booked for someone else. bookings.patient_id is always the account
// holder who booked and paid; bookings.family_member_id, when set, is the
// person actually being seen. Every provider screen should show (and record
// notes about) that person, and say who booked it.
import type { createAdminSupabase } from "@/lib/supabase-server";

type Admin = ReturnType<typeof createAdminSupabase>;

export type FamilyMember = {
  id: string;
  name: string;
  relationship: string | null;
  phone: string | null;
  dob: string | null;
  gender: string | null;
  blood_group: string | null;
  known_conditions: string[] | null;
  current_medications: string[] | null;
  allergies: string[] | null;
};

const FIELDS = "id, name, relationship, phone, dob, gender, blood_group, known_conditions, current_medications, allergies";

/**
 * Family members by id. Uses the service role: family_members rows belong to
 * the patient, so RLS hides them from the provider's own session.
 */
export async function familyMembersByIds(admin: Admin, ids: (string | null | undefined)[]) {
  const wanted = [...new Set(ids.filter(Boolean))] as string[];
  if (!wanted.length) return new Map<string, FamilyMember>();
  const { data } = await admin.from("family_members").select(FIELDS).in("id", wanted);
  return new Map(((data ?? []) as FamilyMember[]).map(m => [m.id, m]));
}

export async function familyMemberFor(admin: Admin, id: string | null | undefined) {
  return id ? (await familyMembersByIds(admin, [id])).get(id) ?? null : null;
}

/**
 * The person being seen, in the shape the note screens expect: the family
 * member's own details when the visit is for them (never the account
 * holder's age, allergies or medicines), otherwise the account holder.
 */
export function seenPatient<T extends { id?: string; name?: string | null }>(holder: T | null, member: FamilyMember | null) {
  if (!member) return holder;
  return {
    id: holder?.id,
    name: member.name,
    dob: member.dob,
    gender: member.gender,
    blood_group: member.blood_group,
    known_conditions: member.known_conditions ?? [],
    current_medications: member.current_medications ?? [],
    allergies: member.allergies ?? [],
    // The account holder's sharing choice and history are about them, not
    // this person, so earlier notes aren't pulled in
    share_medical_records: false,
  } as unknown as T;
}

/** "Booked by Adedotun Bamiduro for their mother", or null for their own visit. */
export function bookedByLine(holderName: string | null | undefined, member: FamilyMember | null) {
  if (!member) return null;
  const by = holderName?.trim() || "the account holder";
  const rel = member.relationship?.trim().toLowerCase();
  return rel ? `Booked by ${by} for their ${rel}` : `Booked by ${by}`;
}
