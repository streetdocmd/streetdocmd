-- ============================================================
-- 083: "Give more time" on one request
--
-- A provider has 2 minutes to accept a visit offer and a lab has 30 minutes
-- to accept a test order; after that the request moves on. An admin, or the
-- patient who made the request, can push the current deadline back for that
-- one request only. Every other request keeps the normal window.
--
--   p_kind     'booking' (the open dispatch_queue offer) or 'lab_order'
--   p_minutes  15, 60 or 240 (240 for admins only)
--
-- Limits, counted from when the provider or lab was asked:
--   patients up to 4 hours, admins up to 24 hours.
-- Only an offer that is still open can be extended: once the deadline has
-- passed the request has already moved to the next provider or lab.
-- ============================================================

CREATE OR REPLACE FUNCTION public.give_more_time(p_kind text, p_id uuid, p_minutes int)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user   uuid := (SELECT auth.uid());
  v_admin  boolean;
  v_cap    interval;
  v_new    timestamptz;
  v_offer  record;
  v_order  record;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not signed in'; END IF;
  v_admin := EXISTS (SELECT 1 FROM users WHERE id = v_user AND role = 'admin');
  IF p_minutes NOT IN (15, 60, 240) OR (p_minutes = 240 AND NOT v_admin) THEN
    RAISE EXCEPTION 'Choose 15 minutes or 1 hour';
  END IF;
  v_cap := CASE WHEN v_admin THEN interval '24 hours' ELSE interval '4 hours' END;

  IF p_kind = 'booking' THEN
    SELECT dq.id, dq.sent_at, dq.expires_at, b.patient_id INTO v_offer
    FROM dispatch_queue dq JOIN bookings b ON b.id = dq.booking_id
    WHERE dq.booking_id = p_id AND dq.response IS NULL AND dq.expires_at > now()
      AND b.status IN ('pending', 'paid')
    ORDER BY dq.sent_at DESC LIMIT 1
    FOR UPDATE OF dq;
    IF v_offer.id IS NULL THEN
      RAISE EXCEPTION 'This request is no longer waiting on a provider';
    END IF;
    IF NOT v_admin AND v_offer.patient_id IS DISTINCT FROM v_user THEN
      RAISE EXCEPTION 'Request not found';
    END IF;
    v_new := least(v_offer.expires_at + make_interval(mins => p_minutes), v_offer.sent_at + v_cap);
    IF v_new <= v_offer.expires_at THEN
      RAISE EXCEPTION 'This request already has the most time it can have';
    END IF;
    UPDATE dispatch_queue SET expires_at = v_new WHERE id = v_offer.id;
    RETURN v_new;

  ELSIF p_kind = 'lab_order' THEN
    SELECT id, status, patient_id, lab_requested_at, lab_deadline INTO v_order
    FROM investigation_orders WHERE id = p_id FOR UPDATE;
    IF v_order.id IS NULL OR (NOT v_admin AND v_order.patient_id IS DISTINCT FROM v_user) THEN
      RAISE EXCEPTION 'Order not found';
    END IF;
    IF v_order.status <> 'lab_requested' OR v_order.lab_deadline IS NULL OR v_order.lab_deadline <= now() THEN
      RAISE EXCEPTION 'This order is no longer waiting on a lab';
    END IF;
    v_new := least(v_order.lab_deadline + make_interval(mins => p_minutes),
                   COALESCE(v_order.lab_requested_at, now()) + v_cap);
    IF v_new <= v_order.lab_deadline THEN
      RAISE EXCEPTION 'This order already has the most time it can have';
    END IF;
    UPDATE investigation_orders SET lab_deadline = v_new WHERE id = p_id;
    INSERT INTO investigation_order_events (order_id, from_status, to_status, actor_id, actor_role, note, data)
    VALUES (p_id, v_order.status, v_order.status, v_user, CASE WHEN v_admin THEN 'admin' ELSE 'patient' END,
            'Lab given more time to accept', jsonb_build_object('minutes', p_minutes, 'deadline', v_new));
    RETURN v_new;
  END IF;

  RAISE EXCEPTION 'Unknown request type';
END;
$$;

REVOKE ALL ON FUNCTION public.give_more_time(text, uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.give_more_time(text, uuid, int) TO authenticated;
