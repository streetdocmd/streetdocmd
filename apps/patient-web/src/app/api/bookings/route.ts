import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase, getRequestSupabase } from "@/lib/supabase-server";
import { SERVICE_LABELS, SERVICE_PROFESSION, SERVICE_DURATION_MINUTES } from "@/lib/shared";
import type { ServiceType, Profession } from "@/lib/shared";

// A follow-up books the same way any other visit does — same profession,
// same booking mechanics — the only differences are the discounted price
// and preferred_provider_id (continuity). No separate service_type per
// follow-up type; "home visit vs virtual vs lab review vs clinical
// review" describes the follow-up's *intent*, not a different pricing
// bucket to dispatch on.
const FOLLOW_UP_SERVICE_TYPE: Record<Profession, ServiceType> = {
  doctor: "general_consultation",
  nurse: "nursing_care",
  physiotherapist: "physiotherapy_session",
  lab_scientist: "general_consultation", // no self-registered lab_scientist booking path exists yet
};

// A "preferred provider" request is first contact, not a continuity
// follow-up — a physiotherapist should be booked as an assessment here,
// never a session (that only ever follows a completed assessment).
const TARGETED_PROVIDER_SERVICE_TYPE: Record<Profession, ServiceType> = {
  ...FOLLOW_UP_SERVICE_TYPE,
  physiotherapist: "physiotherapy_assessment",
};

// Providers set their own price per bookable service (provider_services.service_type).
// There is no fallback price: a provider who hasn't priced a service can't be booked
// for it, and the patient's provider lists leave them out.
async function providerPrice(
  admin: ReturnType<typeof createAdminSupabase>,
  providerId: string,
  serviceType: ServiceType,
): Promise<number | null> {
  const { data } = await admin
    .from("provider_services")
    .select("price")
    .eq("provider_id", providerId)
    .eq("service_type", serviceType)
    .eq("active", true)
    .maybeSingle();
  const price = Number(data?.price);
  return price > 0 ? price : null;
}

export async function POST(req: NextRequest) {
  try {
    // Web (cookie session) or the patient mobile app (Bearer token)
    const { supabase, user } = await getRequestSupabase(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await req.json();
    const { care_episode_id, follow_up_id, wellness_package_id, targeted_provider_id, scheduled_at, referral_id } = body;
    let { service_type, patient_lat, patient_lng, patient_address, notes, family_member_id } = body;

    if (patient_lat == null || patient_lng == null || !patient_address) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    // ASAP (the default) leaves this null, unchanged from before scheduling
    // existed. A patient-picked slot must be a real, future timestamp.
    let resolvedScheduledAt: string | null = null;
    if (scheduled_at) {
      const parsed = new Date(scheduled_at);
      if (isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        return NextResponse.json({ error: "Invalid scheduled time" }, { status: 400 });
      }
      resolvedScheduledAt = parsed.toISOString();
    }

    const admin = createAdminSupabase();

    // Booking from a specialist referral (migration 088): only the patient's own open
    // referral. The visit joins the referring doctor's care journey and is for the
    // same person the referral was for.
    let referral: { id: string; care_episode_id: string | null; family_member_id: string | null; specialty: string; reason: string; referrer: string | null } | null = null;
    if (referral_id) {
      const { data: r } = await admin
        .from("specialist_referrals")
        .select("id, care_episode_id, family_member_id, specialty, reason, status, referrer:providers!specialist_referrals_referring_provider_id_fkey(name)")
        .eq("id", referral_id)
        .eq("patient_id", user.id)
        .maybeSingle();
      if (!r || r.status !== "open") {
        return NextResponse.json({ error: "That referral is no longer open." }, { status: 400 });
      }
      referral = {
        id: r.id, care_episode_id: r.care_episode_id, family_member_id: r.family_member_id,
        specialty: r.specialty, reason: r.reason, referrer: (r as any).referrer?.name ?? null,
      };
      if (referral.family_member_id) family_member_id = referral.family_member_id;
    }

    // Optional "request care for someone else" — only accepted if the
    // family member actually belongs to this patient's own account.
    let familyMemberId: string | null = null;
    if (family_member_id) {
      const { data: familyMember } = await supabase
        .from("family_members")
        .select("*")
        .eq("id", family_member_id)
        .eq("account_holder_id", user.id)
        .maybeSingle();
      familyMemberId = familyMember?.id ?? null;
      if (!familyMemberId) {
        return NextResponse.json({ error: "Invalid family member" }, { status: 400 });
      }
      // The provider calls the person being seen (migration 075)
      if (String((familyMember as any).phone ?? "").replace(/\D/g, "").length < 10) {
        return NextResponse.json({ error: `Add ${(familyMember as any).name}'s phone number so the provider can reach them.` }, { status: 400 });
      }
    }

    // Optional link to an existing care episode (e.g. "book a follow-up"
    // from the patient's My Care page) — only accepted if it's actually
    // this patient's own episode, checked via their own RLS-scoped
    // session rather than trusting the client-sent id outright.
    let careEpisodeId: string | null = null;
    if (care_episode_id) {
      const { data: episode } = await supabase
        .from("care_episodes")
        .select("id")
        .eq("id", care_episode_id)
        .eq("patient_id", user.id)
        .maybeSingle();
      careEpisodeId = episode?.id ?? null;
    }
    if (!careEpisodeId && referral?.care_episode_id) careEpisodeId = referral.care_episode_id;

    // Booking a specific pending follow-up ("Continue your care with Dr.
    // X" / "Book follow-up") — resolves the service type, episode, and
    // preferred provider from the follow-up record itself rather than
    // trusting whatever the client sends for those.
    let isFollowUp = false;
    let preferredProviderId: string | null = null;
    let resolvedFollowUpId: string | null = null;

    if (follow_up_id) {
      const { data: followUp } = await supabase
        .from("follow_ups")
        .select("id, care_episode_id, continuing_provider_id, status")
        .eq("id", follow_up_id)
        .eq("patient_id", user.id)
        .maybeSingle();

      if (followUp && followUp.status === "scheduled") {
        isFollowUp = true;
        resolvedFollowUpId = followUp.id;
        careEpisodeId = followUp.care_episode_id;
        preferredProviderId = followUp.continuing_provider_id;

        if (preferredProviderId) {
          const { data: preferredProvider } = await admin
            .from("providers")
            .select("profession")
            .eq("id", preferredProviderId)
            .single();
          if (preferredProvider) service_type = FOLLOW_UP_SERVICE_TYPE[preferredProvider.profession as Profession];
        }
      }
    }

    // "Have a preferred provider?" — a patient targeting one specific
    // provider by their referral code. Service type and profession are
    // derived from that provider's actual profession, never trusted from
    // the client, same as the follow_up_id path above.
    let resolvedTargetedProviderId: string | null = null;
    let targetedProvider: any = null;
    if (targeted_provider_id && !isFollowUp) {
      const { data: found } = await admin
        .from("providers")
        .select("id, profession, specialist_field, clinic_name, clinic_address, clinic_lat, clinic_lng, clinic_verified_at")
        .eq("id", targeted_provider_id)
        .eq("verification_status", "verified")
        .maybeSingle();
      targetedProvider = found;
      if (!targetedProvider) {
        return NextResponse.json({ error: "That provider is no longer available" }, { status: 400 });
      }
      resolvedTargetedProviderId = targetedProvider.id;
      // Keep the service the patient picked when this provider's profession offers it
      // (provider list on a service page); otherwise derive it from the profession
      // (booking by provider code, where no service was chosen).
      const picked = service_type as ServiceType | undefined;
      if (!picked || !SERVICE_LABELS[picked] || SERVICE_PROFESSION[picked] !== targetedProvider.profession) {
        service_type = TARGETED_PROVIDER_SERVICE_TYPE[targetedProvider.profession as Profession];
      }
    }

    if (!service_type || !SERVICE_LABELS[service_type as ServiceType]) {
      return NextResponse.json({ error: "Invalid service type" }, { status: 400 });
    }

    // Specialist consultations (migration 088): a chosen specialist, a booked time,
    // and the visit happens wherever that specialist sees patients
    let visitLocation: "home" | "clinic" = "home";
    if (service_type === "specialist_consultation") {
      if (!targetedProvider || !String(targetedProvider.specialist_field ?? "").trim()) {
        return NextResponse.json({ error: "Please choose a specialist for this consultation." }, { status: 400 });
      }
      if (!resolvedScheduledAt) {
        return NextResponse.json({ error: "Pick a date and time for the consultation." }, { status: 400 });
      }
      const { data: offer } = await admin
        .from("provider_services")
        .select("visit_mode")
        .eq("provider_id", targetedProvider.id)
        .eq("service_type", "specialist_consultation")
        .eq("active", true)
        .maybeSingle();
      if (offer?.visit_mode === "clinic") {
        if (!targetedProvider.clinic_verified_at || targetedProvider.clinic_lat == null || targetedProvider.clinic_lng == null) {
          return NextResponse.json({ error: "This specialist's clinic isn't ready for bookings yet. Please choose another specialist." }, { status: 400 });
        }
        visitLocation = "clinic";
        patient_lat = targetedProvider.clinic_lat;
        patient_lng = targetedProvider.clinic_lng;
        patient_address = [targetedProvider.clinic_name, targetedProvider.clinic_address].filter(Boolean).join(", ");
      } else if (offer?.visit_mode !== "home") {
        return NextResponse.json({ error: "This specialist isn't taking consultations right now. Please choose another specialist." }, { status: 400 });
      }
    }

    if (referral) {
      const intro = `Referred${referral.referrer ? ` by ${referral.referrer}` : ""} to ${referral.specialty}: ${referral.reason}`;
      notes = notes ? `${intro}\n\n${notes}` : intro;
    }

    // A chosen provider (or the continuing provider on a follow-up) charges their own
    // rate. Wellness Check is the one service booked without choosing anyone: its
    // price comes from the package below.
    const pricingProviderId = resolvedTargetedProviderId ?? (isFollowUp ? preferredProviderId : null);
    let standardFee: number | null = null;
    if (service_type !== "wellness_check") {
      if (!pricingProviderId) {
        return NextResponse.json({ error: "Please choose a provider for this visit." }, { status: 400 });
      }
      standardFee = await providerPrice(admin, pricingProviderId, service_type as ServiceType);
      if (standardFee === null) {
        return NextResponse.json({
          error: isFollowUp
            ? "Your provider hasn't set a price for this visit yet. Please try again later, or book another provider."
            : "This provider hasn't set a price for this service yet. Please choose another provider.",
        }, { status: 400 });
      }
    }

    // Wellness Check is priced by the tier the patient chose. The fee is never
    // trusted from the client, only the package price looked up here.
    let resolvedWellnessPackageId: string | null = null;
    if (service_type === "wellness_check") {
      if (!wellness_package_id) {
        return NextResponse.json({ error: "Missing wellness_package_id" }, { status: 400 });
      }
      const { data: pkg } = await admin
        .from("wellness_packages")
        .select("id, price")
        .eq("id", wellness_package_id)
        .eq("active", true)
        .maybeSingle();
      if (!pkg) return NextResponse.json({ error: "Invalid or inactive wellness package" }, { status: 400 });
      resolvedWellnessPackageId = pkg.id;
      standardFee = pkg.price;
    }

    let fee = standardFee as number;
    if (isFollowUp) {
      const { data: setting } = await admin
        .from("platform_settings")
        .select("value")
        .eq("key", "follow_up_discount_rate")
        .maybeSingle();
      const discountRate = typeof setting?.value === "number" ? setting.value : 0.10;
      fee = Math.round(fee * (1 - discountRate));
    }

    // The patient pays the provider's fee as listed; StreetdocMD's 20 percent comes out of it
    const commission = Math.round(fee * 0.2);

    const row = {
      patient_id: user.id,
      family_member_id: familyMemberId,
      wellness_package_id: resolvedWellnessPackageId,
      service_type,
      profession: SERVICE_PROFESSION[service_type as ServiceType],
      care_episode_id: careEpisodeId,
      is_follow_up: isFollowUp,
      follow_up_id: resolvedFollowUpId,
      preferred_provider_id: preferredProviderId,
      targeted_provider_id: resolvedTargetedProviderId,
      scheduled_at: resolvedScheduledAt,
      duration_minutes: SERVICE_DURATION_MINUTES[service_type as ServiceType],
      patient_lat,
      patient_lng,
      patient_address,
      notes: notes ?? null,
      visit_location: visitLocation,
      referral_id: referral?.id ?? null,
      fee,
      commission,
      net_payout: fee - commission,
      status: "pending_payment",
      payment_status: "pending",
      // provider_id intentionally omitted — set by accept_dispatch() once a provider
      // accepts, which can only happen after the webhook confirms payment and the
      // dispatch trigger fires the booking into the provider pool. preferred_provider_id
      // (if set) only influences dispatch ordering, it does not pin the provider.
    };

    const { data: booking, error } = await admin.from("bookings").insert(row).select("id").single();

    if (error || !booking) {
      return NextResponse.json({ error: error?.message ?? "Failed to create booking" }, { status: 500 });
    }

    if (resolvedFollowUpId) {
      await supabase.from("follow_ups").update({ status: "booked", booking_id: booking.id, updated_at: new Date().toISOString() }).eq("id", resolvedFollowUpId);
    }

    return NextResponse.json({ booking_id: booking.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected server error.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
