-- ============================================================
-- 084: Reopen a visit request that ran out of time
--
-- A visit offer gives a provider 2 minutes. When nobody accepts, a request
-- for a chosen provider ends as 'provider_declined', and a "nearest
-- available" request that runs out of providers ends as 'cancelled'. The
-- patient has paid and no refund has gone out, so instead of booking and
-- paying again, the request can be sent to a provider again with a longer
-- window (an hour, a few hours, a day) so they can accept it later.
--
--   reopen_booking(booking, minutes, provider)
--     provider  defaults to the provider the patient chose, or the last one
--               offered the visit
--     minutes   60 or 240; admins can also give 1440 (24 hours)
--     The offer never runs past the visit's scheduled time.
--
-- Who can reopen:
--   * the patient, for their own 'provider_declined' request, and only to a
--     provider who didn't answer in time (not one who said no)
--   * an admin, for 'provider_declined', or for a paid 'cancelled' request
--     that the system cancelled (no refund due or made), to any verified
--     provider of the right profession
--
-- Also: "Payment received" is now sent only for the first payment, not every
-- time a request goes back to 'paid' (retarget_booking, retry_dispatch_broad
-- and this function all do that).
-- ============================================================

CREATE OR REPLACE FUNCTION public.reopen_booking(p_booking_id uuid, p_minutes int, p_provider_id uuid DEFAULT NULL)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user     uuid := (SELECT auth.uid());
  v_admin    boolean;
  b          bookings%ROWTYPE;
  v_provider uuid;
  v_last     text;
  v_expires  timestamptz;
  v_name     text;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not signed in'; END IF;
  v_admin := EXISTS (SELECT 1 FROM users WHERE id = v_user AND role = 'admin');
  IF p_minutes NOT IN (60, 240, 1440) OR (p_minutes = 1440 AND NOT v_admin) THEN
    RAISE EXCEPTION 'Choose 1 hour or 4 hours';
  END IF;

  SELECT * INTO b FROM bookings WHERE id = p_booking_id FOR UPDATE;
  IF b.id IS NULL OR (NOT v_admin AND b.patient_id IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'Request not found';
  END IF;

  IF b.status = 'provider_declined' THEN
    NULL;
  ELSIF b.status = 'cancelled' AND v_admin
        AND b.payment_status IN ('successful', 'paid') AND b.refund_status IS NULL AND b.provider_id IS NULL THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'This request can''t be reopened (it is %)', replace(b.status::text, '_', ' ');
  END IF;

  IF EXISTS (SELECT 1 FROM dispatch_queue WHERE booking_id = b.id AND response IS NULL AND expires_at > now()) THEN
    RAISE EXCEPTION 'This request is already waiting on a provider';
  END IF;

  v_provider := COALESCE(
    CASE WHEN v_admin THEN p_provider_id END,
    b.targeted_provider_id,
    (SELECT provider_id FROM dispatch_queue WHERE booking_id = b.id ORDER BY sent_at DESC LIMIT 1));
  IF v_provider IS NULL THEN RAISE EXCEPTION 'Choose a provider to send this request to'; END IF;

  IF NOT EXISTS (SELECT 1 FROM providers WHERE id = v_provider AND verification_status = 'verified'
                 AND (b.profession IS NULL OR profession = b.profession)) THEN
    RAISE EXCEPTION 'That provider is not available for this service';
  END IF;

  -- Patients can re-ask a provider who missed the request, not one who declined it
  IF NOT v_admin THEN
    SELECT response INTO v_last FROM dispatch_queue
    WHERE booking_id = b.id AND provider_id = v_provider ORDER BY sent_at DESC LIMIT 1;
    IF v_last = 'declined' THEN
      RAISE EXCEPTION 'This provider said they can''t take this visit. Choose another provider.';
    END IF;
  END IF;

  IF b.scheduled_at IS NOT NULL AND booking_has_conflict(v_provider, b.scheduled_at, b.duration_minutes, b.id) THEN
    RAISE EXCEPTION 'That provider already has a booking at this time';
  END IF;

  v_expires := now() + make_interval(mins => p_minutes);
  IF b.scheduled_at IS NOT NULL THEN
    v_expires := least(v_expires, b.scheduled_at);
    IF v_expires < now() + interval '10 minutes' THEN
      RAISE EXCEPTION 'The visit time has passed or is too close. Book a new time instead.';
    END IF;
  END IF;

  UPDATE bookings
  SET status = 'paid', cancelled_at = NULL,
      targeted_provider_id = CASE WHEN b.targeted_provider_id IS NOT NULL OR v_admin THEN v_provider ELSE NULL END
  WHERE id = b.id;

  -- The insert sends the provider the usual "New visit request" push
  INSERT INTO dispatch_queue (booking_id, provider_id, sent_at, expires_at)
  VALUES (b.id, v_provider, now(), v_expires);

  IF v_admin AND b.patient_id IS NOT NULL THEN
    SELECT name INTO v_name FROM providers WHERE id = v_provider;
    PERFORM notify(b.patient_id, 'visits', 'We''ve asked ' || COALESCE(v_name, 'a provider') || ' again',
      'Your visit request is open again. We''ll let you know as soon as they accept.',
      '/dashboard/book/finding/' || b.id, 'patient');
  END IF;

  RETURN v_expires;
END;
$$;

REVOKE ALL ON FUNCTION public.reopen_booking(uuid, int, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_booking(uuid, int, uuid) TO authenticated;

-- notify_booking_change (079): "Payment received" only after the first payment
CREATE OR REPLACE FUNCTION public.notify_booking_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pname text;
  v_link  text := '/dashboard/book/tracking/' || NEW.id;
BEGIN
  SELECT name INTO v_pname FROM providers WHERE id = NEW.provider_id;
  v_pname := COALESCE(v_pname, 'Your provider');

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    CASE NEW.status
      WHEN 'paid' THEN
        IF OLD.status = 'pending_payment' THEN
          PERFORM notify(NEW.patient_id, 'payments', 'Payment received',
            'Thanks, your payment went through. We''re matching you with a provider now.', v_link, 'patient');
        END IF;
      WHEN 'accepted' THEN
        PERFORM notify(NEW.patient_id, 'visits', v_pname || ' accepted your visit',
          'You can follow their progress and contact them from your visit page.', v_link, 'patient');
      WHEN 'en_route' THEN
        PERFORM notify(NEW.patient_id, 'visits', v_pname || ' is on the way',
          'Track them live from your visit page.', v_link, 'patient', '{push}');
      WHEN 'arrived' THEN
        PERFORM notify(NEW.patient_id, 'visits', v_pname || ' has arrived',
          'Your provider is at your address.', v_link, 'patient', '{push}');
      WHEN 'completed' THEN
        PERFORM notify(NEW.patient_id, 'visits', 'Your visit is complete',
          'Your visit record is ready. Tell us how it went with a quick rating.', '/dashboard/book/rate/' || NEW.id, 'patient');
      WHEN 'cancelled' THEN
        PERFORM notify(NEW.patient_id, 'visits', 'Your visit was cancelled',
          'If you paid, we''ll refund you. You can book again at any time.', '/dashboard/bookings', 'patient');
        IF NEW.provider_id IS NOT NULL AND OLD.status IN ('accepted', 'en_route', 'arrived') THEN
          PERFORM notify(provider_user(NEW.provider_id), 'visits', 'A visit was cancelled',
            'The patient cancelled a visit you had accepted. You don''t need to travel.', '/dashboard', 'provider');
        END IF;
      WHEN 'expired', 'provider_declined' THEN
        PERFORM notify(NEW.patient_id, 'visits', 'We couldn''t find a provider',
          'No provider was free for your request. If you paid, we''ll refund you. Please try again soon.', '/dashboard/bookings', 'patient');
      ELSE NULL;
    END CASE;
  END IF;

  IF NEW.refund_status = 'due' AND OLD.refund_status IS DISTINCT FROM 'due' THEN
    PERFORM notify_admins_details('Refund due', 'A paid visit was cancelled and needs a refund.', '/dashboard/finance',
      admin_person_details('Patient', NEW.patient_id) || admin_person_details('Provider', provider_user(NEW.provider_id)) || jsonb_build_array(
        jsonb_build_array('Visit', initcap(replace(NEW.service_type::text, '_', ' '))),
        jsonb_build_array('Amount paid', '₦' || to_char(NEW.fee + COALESCE(NEW.service_charge, 0), 'FM999,999,999')),
        jsonb_build_array('Booking', left(NEW.id::text, 8))));
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '% failed: %', TG_NAME, SQLERRM;
  RETURN NULL;
END;
$function$;
