import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase-server";
import ServicesClient from "./ServicesClient";
import SpecialistSetup from "./SpecialistSetup";

export default async function ServicesPage() {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: provider } = await supabase
    .from("providers")
    .select("id, profession, specialist_field, clinic_name, clinic_address, clinic_lat, clinic_lng, clinic_verified_at")
    .eq("user_id", user.id)
    .single();
  if (!provider) redirect("/dashboard");

  const { data: services } = await supabase
    .from("provider_services")
    .select("id, name, description, price, duration_minutes, active, service_type, visit_mode, created_at")
    .eq("provider_id", provider.id)
    .order("created_at", { ascending: false });

  // Doctors with a specialist field can take specialist consultations (migration 088)
  const specialistField = provider.profession === "doctor" ? String(provider.specialist_field ?? "").trim() : "";
  const specialistOffer = (services ?? [])
    .filter(s => s.service_type === "specialist_consultation")
    .sort((a, b) => Number(b.active) - Number(a.active))[0];

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-[24px] font-extrabold leading-tight tracking-[-0.02em] text-navy">Rates and services</h1>
        <p className="text-sm text-muted mt-0.5">
          Set your rate for each visit type. Patients pay this rate with nothing added, and you receive 80 percent of it.
        </p>
      </div>

      {specialistField && (
        <SpecialistSetup
          providerId={provider.id}
          specialistField={specialistField}
          initialOffer={(specialistOffer as any) ?? null}
          initialClinic={{
            clinic_name: provider.clinic_name ?? null,
            clinic_address: provider.clinic_address ?? null,
            clinic_lat: provider.clinic_lat ?? null,
            clinic_lng: provider.clinic_lng ?? null,
            clinic_verified_at: provider.clinic_verified_at ?? null,
          }}
        />
      )}

      <ServicesClient
        providerId={provider.id}
        profession={provider.profession}
        initialServices={(services ?? []).filter(s => s.service_type !== "specialist_consultation")}
      />
    </div>
  );
}
