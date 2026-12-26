import { NextRequest, NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase-server";

const NIGERIA_BBOX = "2.6,4.2,14.7,13.9";

// Where an address is, from OpenStreetMap (Photon). Good enough for distances;
// an admin checks the venue itself before patients can book it.
async function geocode(q: string): Promise<{ lat: number; lng: number } | null> {
  try {
    const res = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1&bbox=${NIGERIA_BBOX}`, {
      cache: "no-store",
      headers: { "User-Agent": "StreetdocMD (contact@streetdocmd.com)" },
    });
    if (!res.ok) return null;
    const json = await res.json();
    const [lng, lat] = json.features?.[0]?.geometry?.coordinates ?? [];
    return typeof lat === "number" && typeof lng === "number" ? { lat, lng } : null;
  } catch {
    return null;
  }
}

const inNigeria = (lat: number, lng: number) => lat >= 4 && lat <= 14 && lng >= 2.5 && lng <= 15;

// A specialist saves the clinic where they see patients (migration 088). Saved with
// the provider's own session, so the database clears any earlier verification and
// alerts admins to check the venue.
export async function POST(req: NextRequest) {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const name = String(body.clinic_name ?? "").trim().slice(0, 120);
  const address = String(body.clinic_address ?? "").trim().slice(0, 300);
  if (!name || address.length < 8) {
    return NextResponse.json({ error: "Enter the clinic's name and full address." }, { status: 400 });
  }

  let lat = Number(body.lat);
  let lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !inNigeria(lat, lng)) {
    const found = await geocode(address);
    if (!found || !inNigeria(found.lat, found.lng)) {
      return NextResponse.json({
        error: "We couldn't find that address on the map. Add the area and city, or press \"I'm at the clinic now\" while you're there.",
      }, { status: 400 });
    }
    ({ lat, lng } = found);
  }

  const { data: provider } = await supabase.from("providers").select("id").eq("user_id", user.id).maybeSingle();
  if (!provider) return NextResponse.json({ error: "Provider profile not found." }, { status: 404 });

  const { data, error } = await supabase
    .from("providers")
    .update({ clinic_name: name, clinic_address: address, clinic_lat: lat, clinic_lng: lng })
    .eq("id", provider.id)
    .select("clinic_name, clinic_address, clinic_lat, clinic_lng, clinic_verified_at")
    .single();
  if (error || !data) return NextResponse.json({ error: "Couldn't save the clinic. Please try again." }, { status: 500 });

  return NextResponse.json(data);
}
