import { NextRequest, NextResponse } from "next/server";
import { createServerSupabase, createAdminSupabase } from "@/lib/supabase-server";

export async function GET(req: NextRequest) {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const code = req.nextUrl.searchParams.get("code")?.trim().toUpperCase();
  if (!code) return NextResponse.json({ error: "Missing code" }, { status: 400 });

  const admin = createAdminSupabase();
  const { data: provider } = await admin
    .from("providers")
    .select("id, name, photo_url, specialty, profession, bio, rating, total_visits")
    .eq("referral_code", code)
    .eq("verification_status", "verified")
    .maybeSingle();

  if (!provider) return NextResponse.json({ error: "No provider found with that code" }, { status: 404 });

  // A specialist taking consultations is booked on the specialist page (migration 088),
  // where the patient sees their clinic or home visit and picks a time
  const { data: extra } = await admin
    .from("providers")
    .select("specialist_field, clinic_verified_at")
    .eq("id", provider.id)
    .maybeSingle();
  const field = String(extra?.specialist_field ?? "").trim();
  let specialistHref: string | null = null;
  if (field) {
    const { data: offer } = await admin
      .from("provider_services")
      .select("visit_mode, price")
      .eq("provider_id", provider.id)
      .eq("service_type", "specialist_consultation")
      .eq("active", true)
      .maybeSingle();
    const bookable = offer && Number(offer.price) > 0
      && (offer.visit_mode === "home" || (offer.visit_mode === "clinic" && !!extra?.clinic_verified_at));
    if (bookable) {
      specialistHref = `/dashboard/book/specialist?specialty=${encodeURIComponent(field)}&provider=${provider.id}`;
    }
  }

  return NextResponse.json({ ...provider, specialistHref });
}
