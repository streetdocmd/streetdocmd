import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight, KeyRound, Stethoscope, UserRound } from "lucide-react";
import { createAdminSupabase, createServerSupabase } from "@/lib/supabase-server";
import { formatNaira } from "@/lib/shared";
import { distanceKm, loadSpecialists, specialtyKey } from "@/lib/specialists";
import { Card, Notice, TopBar, cx, focusRing } from "@/components/ds";
import BookProviderClient from "../[service]/BookProviderClient";

export const dynamic = "force-dynamic";

// "See a specialist" (migration 088): pick a specialty, then a specialist who sees
// patients at their clinic or comes to the patient. Referrals from a visit open
// straight on the specialty the doctor chose.
export default async function SpecialistPage({
  searchParams,
}: {
  searchParams: { specialty?: string; referral?: string; provider?: string };
}) {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminSupabase();

  // A referral from one of the patient's visits
  let referral: { id: string; specialty: string; reason: string; urgency: string; specialist_provider_id: string | null; referrer: string | null } | null = null;
  if (searchParams.referral) {
    const { data: r } = await admin
      .from("specialist_referrals")
      .select("id, specialty, reason, urgency, status, specialist_provider_id, referrer:providers!specialist_referrals_referring_provider_id_fkey(name)")
      .eq("id", searchParams.referral)
      .eq("patient_id", user.id)
      .maybeSingle();
    if (r && r.status === "open") {
      referral = {
        id: r.id, specialty: r.specialty, reason: r.reason, urgency: r.urgency,
        specialist_provider_id: r.specialist_provider_id, referrer: (r as any).referrer?.name ?? null,
      };
    }
  }

  const all = await loadSpecialists();

  // Distances are measured from the patient's last home visit address, when there is one
  const { data: last } = await admin
    .from("bookings")
    .select("patient_lat, patient_lng")
    .eq("patient_id", user.id)
    .eq("visit_location", "home")
    .not("patient_lat", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const origin = last?.patient_lat != null && last?.patient_lng != null
    ? { lat: Number(last.patient_lat), lng: Number(last.patient_lng) }
    : null;

  const wanted = searchParams.specialty ?? referral?.specialty;

  // ── Specialists in one specialty ──
  if (wanted) {
    const key = specialtyKey(wanted);
    const name = all.find(s => s.specialtyKey === key)?.specialtyName ?? wanted.trim();
    const providers = all
      .filter(s => s.specialtyKey === key)
      .map(s => ({
        ...s,
        visit: s.visit && {
          ...s.visit,
          distanceKm: origin && s.visit.lat != null && s.visit.lng != null
            ? distanceKm(origin, { lat: s.visit.lat, lng: s.visit.lng })
            : null,
        },
      }))
      .sort((a, b) =>
        (a.visit?.distanceKm ?? Infinity) - (b.visit?.distanceKm ?? Infinity) || b.rating - a.rating);

    const intro = referral ? (
      <Notice tone={referral.urgency === "urgent" ? "danger" : "info"} className="mb-3">
        <b>{referral.referrer ?? "Your doctor"}</b> referred you to {referral.specialty}
        {referral.urgency === "urgent" ? ", urgently" : referral.urgency === "soon" ? ", within the next few days" : ""}:{" "}
        {referral.reason}
      </Notice>
    ) : null;

    if (!providers.length) {
      return (
        <div className="mx-auto max-w-2xl">
          <TopBar title={name} backHref="/dashboard/book/specialist" className="-mx-5 -mt-2 md:mx-0" />
          {intro}
          <Card className="text-center">
            <p className="font-bold text-navy">No {name} specialists are taking bookings yet</p>
            <p className="mt-1 text-ds-sm text-muted">
              We&apos;re adding specialists every week. In the meantime, a general consultation doctor can advise you and refer you on.
            </p>
            <Link href="/dashboard/book/general_consultation" className={cx("mt-3 inline-block text-ds-sm font-bold text-accent", focusRing)}>
              Book a general consultation
            </Link>
          </Card>
        </div>
      );
    }

    return (
      <BookProviderClient
        title={name}
        subtitle={origin
          ? "Verified specialists, nearest first. Each sets their own price."
          : "Verified specialists. Each sets their own price."}
        service="specialist_consultation"
        providers={providers}
        scheduledOnly
        backHref="/dashboard/book/specialist"
        referralId={referral?.id}
        careEpisodeId={undefined}
        intro={intro}
        openProviderId={searchParams.provider ?? referral?.specialist_provider_id ?? undefined}
      />
    );
  }

  // ── Choose a specialty ──
  const groups = new Map<string, { name: string; count: number; from: number; clinic: number; home: number }>();
  for (const s of all) {
    const g = groups.get(s.specialtyKey) ?? { name: s.specialtyName, count: 0, from: Infinity, clinic: 0, home: 0 };
    g.count += 1;
    g.from = Math.min(g.from, s.price);
    if (s.visit?.mode === "clinic") g.clinic += 1; else g.home += 1;
    groups.set(s.specialtyKey, g);
  }
  const specialties = Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="mx-auto max-w-2xl">
      <TopBar title="See a specialist" backHref="/dashboard" className="-mx-5 -mt-2 md:mx-0" />
      <p className="mb-4 text-ds-xs text-muted">
        Book a consultant directly: a paediatrician, an orthopaedic surgeon and more. Some see you at their clinic, others come to you.
      </p>

      {specialties.length === 0 ? (
        <Card className="text-center">
          <p className="font-bold text-navy">Specialists are joining soon</p>
          <p className="mt-1 text-ds-sm text-muted">
            For now, book a general consultation. The doctor can refer you to a specialist if you need one.
          </p>
        </Card>
      ) : (
        <ul className="space-y-3">
          {specialties.map(g => (
            <li key={g.name}>
              <Link
                href={`/dashboard/book/specialist?specialty=${encodeURIComponent(g.name)}`}
                className={cx("flex items-center gap-3.5 rounded-ds-lg border border-line bg-surface p-4 shadow-ds-sm hover:border-accent/40", focusRing)}
              >
                <span className="grid h-11 w-11 flex-none place-items-center rounded-[14px] bg-sky text-brand">
                  <UserRound size={22} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <b className="block text-ds-control text-navy">{g.name}</b>
                  <span className="block text-ds-xs text-muted">
                    {g.count} specialist{g.count === 1 ? "" : "s"}
                    {g.clinic > 0 && g.home > 0 ? " · clinic or home" : g.clinic > 0 ? " · at their clinic" : " · comes to you"}
                    {" · from "}{formatNaira(g.from)}
                  </span>
                </span>
                <ChevronRight size={20} className="text-muted" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-6 space-y-3">
        <Link href="/dashboard/book/preferred-provider"
          className={cx("flex items-center gap-3 rounded-ds-lg border border-line bg-surface p-4", focusRing)}>
          <KeyRound size={20} className="flex-none text-brand" aria-hidden />
          <span className="min-w-0 flex-1">
            <b className="block text-ds-sm text-ink">Already see a specialist?</b>
            <span className="text-ds-xs text-muted">Book them with their StreetdocMD booking code</span>
          </span>
          <ChevronRight size={20} className="text-muted" aria-hidden />
        </Link>
        <Link href="/dashboard/book/general_consultation"
          className={cx("flex items-center gap-3 rounded-ds-lg border border-line bg-surface p-4", focusRing)}>
          <Stethoscope size={20} className="flex-none text-brand" aria-hidden />
          <span className="min-w-0 flex-1">
            <b className="block text-ds-sm text-ink">Not sure which specialist?</b>
            <span className="text-ds-xs text-muted">Start with a general consultation. The doctor can refer you.</span>
          </span>
          <ChevronRight size={20} className="text-muted" aria-hidden />
        </Link>
      </div>
    </div>
  );
}
