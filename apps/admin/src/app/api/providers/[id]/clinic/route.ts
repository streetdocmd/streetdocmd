import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase-server";
import { requireAdminApi } from "@/lib/admin-auth";

// An admin confirms a specialist's clinic is real and at the address given
// (migration 088). Patients only see clinic consultations once it's checked.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAdminApi();
  if ("response" in auth) return auth.response;

  const { action } = await req.json().catch(() => ({ action: null }));
  if (action !== "verify" && action !== "unverify") {
    return NextResponse.json({ error: "Invalid action." }, { status: 400 });
  }

  const admin = createAdminSupabase();
  const { data: provider } = await admin
    .from("providers")
    .select("id, clinic_address, clinic_lat, clinic_lng")
    .eq("id", params.id)
    .maybeSingle();
  if (!provider) return NextResponse.json({ error: "Provider not found." }, { status: 404 });
  if (action === "verify" && (!provider.clinic_address || provider.clinic_lat == null || provider.clinic_lng == null)) {
    return NextResponse.json({ error: "This provider hasn't added a clinic with a location yet." }, { status: 400 });
  }

  const { error } = await admin
    .from("providers")
    .update(action === "verify"
      ? { clinic_verified_at: new Date().toISOString(), clinic_verified_by: auth.user.id }
      : { clinic_verified_at: null, clinic_verified_by: null })
    .eq("id", params.id);
  if (error) return NextResponse.json({ error: "Couldn't save. Please try again." }, { status: 500 });

  return NextResponse.json({ ok: true });
}
