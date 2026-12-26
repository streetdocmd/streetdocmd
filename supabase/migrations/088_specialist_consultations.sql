-- ============================================================
-- Migration 088: Specialist consultations
--
-- Consultants (paediatricians, orthopaedic surgeons...) can be booked
-- directly by specialty, either at their own clinic or at the patient's
-- home. Each specialist picks one visit type for now; it is stored on
-- their provider_services row, so allowing both later needs no rebuild.
--
--   * service type 'specialist_consultation' (profession doctor)
--   * providers.clinic_*: the specialist's venue. A clinic visit is only
--     listed to patients once an admin has verified the venue; changing
--     the address clears the verification.
--   * provider_services.visit_mode: 'clinic' or 'home'
--   * bookings.visit_location: where this visit happens
--   * specialist requests are always scheduled and the specialist gets
--     hours, not 2 minutes, to accept (a consultant won't be watching
--     the app the moment a request arrives)
--   * specialist_referrals: a doctor refers a patient to a specialty
--     during a visit; the patient books from My Care
--
-- Not included (on hold): video consultations, and a lower commission
-- for patients a specialist brings in.
-- ============================================================

-- ── 1. Service type ───────────────────────────────────────────
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_service_type_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_service_type_check CHECK (service_type IN (
  'general_consultation', 'wellness_check', 'wound_care', 'elderly_review',
  'nursing_care', 'custom_request', 'physiotherapy_assessment', 'physiotherapy_session',
  'specialist_consultation'
));

ALTER TABLE provider_services DROP CONSTRAINT IF EXISTS provider_services_service_type_check;
ALTER TABLE provider_services ADD CONSTRAINT provider_services_service_type_check CHECK (
  service_type IS NULL OR service_type IN (
    'general_consultation', 'wellness_check', 'wound_care', 'elderly_review',
    'nursing_care', 'custom_request', 'physiotherapy_assessment', 'physiotherapy_session',
    'specialist_consultation'
  )
);

-- ── 2. Visit type per service ─────────────────────────────────
ALTER TABLE provider_services ADD COLUMN IF NOT EXISTS visit_mode text;
DO $$ BEGIN
  ALTER TABLE provider_services ADD CONSTRAINT provider_services_visit_mode_check
    CHECK (visit_mode IS NULL OR visit_mode IN ('home', 'clinic'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── 3. Clinic venue ───────────────────────────────────────────
ALTER TABLE providers
  ADD COLUMN IF NOT EXISTS clinic_name         text,
  ADD COLUMN IF NOT EXISTS clinic_address      text,
  ADD COLUMN IF NOT EXISTS clinic_lat          double precision,
  ADD COLUMN IF NOT EXISTS clinic_lng          double precision,
  ADD COLUMN IF NOT EXISTS clinic_verified_at  timestamptz,
  ADD COLUMN IF NOT EXISTS clinic_verified_by  uuid REFERENCES users(id);

-- Providers edit their own row, so only admins (or the service role) may
-- set the verification, and a changed venue has to be verified again.
CREATE OR REPLACE FUNCTION public.guard_clinic_verification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user  uuid := (SELECT auth.uid());
  v_admin boolean;
BEGIN
  v_admin := v_user IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = v_user AND role = 'admin');

  IF NOT v_admin THEN
    NEW.clinic_verified_at := OLD.clinic_verified_at;
    NEW.clinic_verified_by := OLD.clinic_verified_by;
  END IF;

  IF NEW.clinic_address IS DISTINCT FROM OLD.clinic_address
     OR NEW.clinic_lat IS DISTINCT FROM OLD.clinic_lat
     OR NEW.clinic_lng IS DISTINCT FROM OLD.clinic_lng THEN
    IF NOT v_admin OR NEW.clinic_verified_at IS NOT DISTINCT FROM OLD.clinic_verified_at THEN
      NEW.clinic_verified_at := NULL;
      NEW.clinic_verified_by := NULL;
    END IF;

    IF NOT v_admin AND NEW.clinic_address IS NOT NULL THEN
      BEGIN
        PERFORM notify_admins_details('Clinic to verify',
          NEW.name || ' added or changed their clinic. Check the venue before patients can book visits there.',
          '/dashboard/providers/' || NEW.id,
          jsonb_build_array(
            jsonb_build_array('Specialist', NEW.name),
            jsonb_build_array('Clinic', COALESCE(NEW.clinic_name, '')),
            jsonb_build_array('Address', NEW.clinic_address)));
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'clinic alert failed: %', SQLERRM;
      END;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS providers_guard_clinic ON providers;
CREATE TRIGGER providers_guard_clinic
  BEFORE UPDATE ON providers
  FOR EACH ROW EXECUTE FUNCTION public.guard_clinic_verification();

-- ── 4. Where a visit happens ──────────────────────────────────
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS visit_location text NOT NULL DEFAULT 'home';
DO $$ BEGIN
  ALTER TABLE bookings ADD CONSTRAINT bookings_visit_location_check
    CHECK (visit_location IN ('home', 'clinic'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── 5. Specialist referrals ───────────────────────────────────
CREATE TABLE IF NOT EXISTS public.specialist_referrals (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id             uuid NOT NULL REFERENCES users(id),
  family_member_id       uuid REFERENCES family_members(id),
  care_episode_id        uuid REFERENCES care_episodes(id),
  referring_booking_id   uuid REFERENCES bookings(id),
  referring_provider_id  uuid NOT NULL REFERENCES providers(id),
  specialty              text NOT NULL,
  specialist_provider_id uuid REFERENCES providers(id),
  reason                 text NOT NULL,
  urgency                text NOT NULL DEFAULT 'routine' CHECK (urgency IN ('routine', 'soon', 'urgent')),
  status                 text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_note            text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  closed_at              timestamptz
);

CREATE INDEX IF NOT EXISTS specialist_referrals_patient_idx ON specialist_referrals(patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS specialist_referrals_booking_idx ON specialist_referrals(referring_booking_id);

ALTER TABLE public.specialist_referrals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS specialist_referrals_patient_read ON specialist_referrals;
CREATE POLICY specialist_referrals_patient_read ON specialist_referrals
  FOR SELECT TO authenticated
  USING (patient_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS specialist_referrals_provider_read ON specialist_referrals;
CREATE POLICY specialist_referrals_provider_read ON specialist_referrals
  FOR SELECT TO authenticated
  USING (referring_provider_id IN (SELECT id FROM providers WHERE user_id = (SELECT auth.uid())));

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS referral_id uuid REFERENCES specialist_referrals(id);

-- The doctor on a visit refers the patient on to a specialty
CREATE OR REPLACE FUNCTION public.create_specialist_referral(
  p_booking_id    uuid,
  p_specialty     text,
  p_reason        text,
  p_urgency       text DEFAULT 'routine',
  p_specialist_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := (SELECT auth.uid());
  b      record;
  v_prov record;
  v_id   uuid;
  v_name text;
  v_link text;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not signed in'; END IF;

  SELECT * INTO b FROM bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'visit not found'; END IF;

  SELECT id, name INTO v_prov FROM providers WHERE user_id = v_user AND id = b.provider_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'only the provider on this visit can refer'; END IF;

  IF b.status NOT IN ('arrived', 'in_progress', 'completed') THEN
    RAISE EXCEPTION 'you can refer once the visit has started';
  END IF;

  IF NULLIF(trim(p_specialty), '') IS NULL OR NULLIF(trim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION 'choose a specialty and give a reason';
  END IF;

  IF p_urgency NOT IN ('routine', 'soon', 'urgent') THEN
    RAISE EXCEPTION 'invalid urgency';
  END IF;

  IF p_specialist_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM providers WHERE id = p_specialist_id AND verification_status = 'verified'
  ) THEN
    RAISE EXCEPTION 'that specialist is not available';
  END IF;

  INSERT INTO specialist_referrals (
    patient_id, family_member_id, care_episode_id, referring_booking_id, referring_provider_id,
    specialty, specialist_provider_id, reason, urgency
  ) VALUES (
    b.patient_id, b.family_member_id, b.care_episode_id, b.id, v_prov.id,
    trim(p_specialty), p_specialist_id, trim(p_reason), p_urgency
  ) RETURNING id INTO v_id;

  IF b.family_member_id IS NOT NULL THEN
    SELECT name INTO v_name FROM family_members WHERE id = b.family_member_id;
  END IF;

  v_link := '/dashboard/book/specialist?specialty=' || replace(trim(p_specialty), ' ', '+') || '&referral=' || v_id;

  BEGIN
    PERFORM notify(b.patient_id, 'visits',
      CASE WHEN p_urgency = 'urgent' THEN 'Urgent: see a specialist' ELSE 'Referred to a specialist' END,
      v_prov.name || ' recommends ' || COALESCE(v_name, 'you') || ' see a ' || trim(p_specialty) || ' specialist'
        || CASE WHEN p_urgency = 'urgent' THEN ' as soon as possible' WHEN p_urgency = 'soon' THEN ' within the next few days' ELSE '' END
        || '. You can book one on StreetdocMD.',
      v_link, 'patient');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'referral notification failed: %', SQLERRM;
  END;

  RETURN v_id;
END;
$$;

-- The patient closes a referral they've dealt with elsewhere
CREATE OR REPLACE FUNCTION public.close_specialist_referral(p_id uuid, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE specialist_referrals
  SET status = 'closed', closed_at = now(), closed_note = NULLIF(trim(COALESCE(p_note, '')), '')
  WHERE id = p_id AND patient_id = (SELECT auth.uid()) AND status = 'open';
  IF NOT FOUND THEN RAISE EXCEPTION 'referral not found'; END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.create_specialist_referral(uuid, text, text, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_specialist_referral(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_specialist_referral(uuid, text, text, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_specialist_referral(uuid, text) TO authenticated;

-- ── 6. Specialists get hours to accept ────────────────────────
-- Same as migration 038, except specialist requests (always scheduled):
-- the offer stays open until an hour before the visit, at most 12 hours
-- and at least 15 minutes.
CREATE OR REPLACE FUNCTION initial_booking_dispatch()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  nearest  uuid;
  prov     RECORD;
  v_window interval := INTERVAL '2 minutes';
BEGIN
  IF NEW.provider_id IS NOT NULL THEN RETURN NEW; END IF;

  IF NEW.targeted_provider_id IS NOT NULL THEN
    IF NEW.scheduled_at IS NOT NULL
       AND booking_has_conflict(NEW.targeted_provider_id, NEW.scheduled_at, NEW.duration_minutes) THEN
      UPDATE bookings SET status = 'provider_declined' WHERE id = NEW.id AND status = 'paid';
      INSERT INTO notifications_queue (patient_id, channel, message, send_at, type)
      VALUES (
        NEW.patient_id, 'sms',
        'Your preferred provider already has a booking at that time. Open the app to choose another provider or time.',
        now(), 'preferred_provider_declined'
      );
      RETURN NEW;
    END IF;

    IF NEW.service_type = 'specialist_consultation' AND NEW.scheduled_at IS NOT NULL THEN
      v_window := GREATEST(INTERVAL '15 minutes',
                           LEAST(INTERVAL '12 hours', NEW.scheduled_at - now() - INTERVAL '1 hour'));
    END IF;

    INSERT INTO dispatch_queue (booking_id, provider_id, sent_at, expires_at)
    VALUES (NEW.id, NEW.targeted_provider_id, now(), now() + v_window);

    SELECT p.name, u.email INTO prov
    FROM providers p JOIN users u ON u.id = p.user_id
    WHERE p.id = NEW.targeted_provider_id;

    IF prov.email IS NOT NULL THEN
      INSERT INTO notifications_queue (provider_id, channel, subject, message, send_at, type)
      VALUES (
        NEW.targeted_provider_id, 'email',
        CASE WHEN NEW.service_type = 'specialist_consultation'
             THEN 'A patient has booked a specialist consultation with you'
             ELSE 'A patient has requested you directly' END,
        CASE WHEN NEW.service_type = 'specialist_consultation'
             THEN 'A patient has booked a ' || CASE WHEN NEW.visit_location = 'clinic' THEN 'consultation at your clinic' ELSE 'home visit' END
                  || ' for ' || to_char(NEW.scheduled_at AT TIME ZONE 'Africa/Lagos', 'Dy DD Mon, HH12:MI AM')
                  || '. Open the app to accept or decline. The request stays open until '
                  || to_char((now() + v_window) AT TIME ZONE 'Africa/Lagos', 'Dy DD Mon, HH12:MI AM') || '.'
             ELSE 'A patient has booked you directly on StreetdocMD and is waiting for your response. Open the app to accept or decline — the request expires in 2 minutes.' END,
        now(), 'preferred_provider_request'
      );
    END IF;

    RETURN NEW;
  END IF;

  SELECT provider_id INTO nearest
  FROM get_nearby_providers(NEW.patient_lat, NEW.patient_lng, 15, NEW.profession, NEW.preferred_provider_id, NEW.scheduled_at, NEW.duration_minutes)
  LIMIT 1;

  IF nearest IS NOT NULL THEN
    INSERT INTO dispatch_queue (booking_id, provider_id, sent_at, expires_at)
    VALUES (NEW.id, nearest, now(), now() + INTERVAL '2 minutes');
  END IF;

  RETURN NEW;
END;
$$;
