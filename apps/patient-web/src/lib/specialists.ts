import { createAdminSupabase } from "@/lib/supabase-server";
import { weeklyHoursOf } from "@/lib/working-hours";
import type { BookableProvider } from "@/app/dashboard/book/[service]/BookProviderClient";

// Specialist consultations (migration 088). A specialist is a verified doctor with a
// specialist field who has priced "specialist_consultation" and chosen where they see
// patients: at their clinic (listed only once an admin has verified the venue) or at
// the patient's home.

/** "paediatrics " and "Paediatrics" are the same specialty */
export const specialtyKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

const titleCase = (s: string) =>
  s.trim().replace(/\s+/g, " ").replace(/\b([a-z])/g, (m) => m.toUpperCase());

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface Specialist extends BookableProvider {
  specialtyKey: string;
  specialtyName: string;
}

export async function loadSpecialists(): Promise<Specialist[]> {
  const admin = createAdminSupabase();
  const { data: providers } = await admin
    .from("providers")
    .select("*")
    .eq("verification_status", "verified")
    .eq("profession", "doctor")
    .not("specialist_field", "is", null)
    .limit(300);
  const withField = (providers ?? []).filter(p => String(p.specialist_field ?? "").trim());
  if (!withField.length) return [];

  const { data: offers } = await admin
    .from("provider_services")
    .select("provider_id, price, visit_mode")
    .eq("service_type", "specialist_consultation")
    .eq("active", true)
    .in("provider_id", withField.map(p => p.id));
  const offerOf = new Map((offers ?? []).map(o => [o.provider_id as string, o]));

  const out: Specialist[] = [];
  for (const p of withField) {
    const offer = offerOf.get(p.id as string);
    const price = Number(offer?.price);
    if (!offer || !(price > 0)) continue;
    const clinic = offer.visit_mode === "clinic";
    if (clinic && (!p.clinic_verified_at || p.clinic_lat == null || p.clinic_lng == null)) continue;
    if (!clinic && offer.visit_mode !== "home") continue;

    const field = String(p.specialist_field);
    out.push({
      id: p.id as string,
      name: p.name as string,
      photo_url: (p.photo_url as string | null) ?? null,
      specialty: titleCase(field),
      bio: (p.bio as string | null) ?? null,
      rating: Number(p.rating) || 0,
      reviews: Number(p.review_count) || 0,
      total_visits: Number(p.total_visits) || 0,
      years_experience: Number(p.years_experience) || 0,
      available: !!p.available,
      price,
      hours: weeklyHoursOf(p),
      visit: clinic
        ? { mode: "clinic", clinicName: p.clinic_name ?? null, clinicAddress: p.clinic_address ?? null, lat: Number(p.clinic_lat), lng: Number(p.clinic_lng) }
        : { mode: "home", lat: p.lat != null ? Number(p.lat) : null, lng: p.lng != null ? Number(p.lng) : null },
      specialtyKey: specialtyKey(field),
      specialtyName: titleCase(field),
    });
  }
  return out;
}
