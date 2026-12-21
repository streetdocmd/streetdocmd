-- ============================================================
-- 085: Payments we couldn't apply
--
-- Paystack tells the webhook a charge succeeded. Until now, a charge the
-- webhook couldn't apply was only logged and then forgotten, though the
-- patient had been debited:
--   * paid after the booking or order had expired or been cancelled
--   * paid a second time for something already paid
--   * paid a different amount from what it costs
--   * paid for something we can't find
-- Each of these is now kept here as 'refund_due', admins are alerted, and the
-- Finance page lists them until someone marks them refunded or resolved.
--
-- To tell a repeated webhook delivery (same charge) from a second charge,
-- bookings and pharmacy orders now keep the Paystack reference that paid them,
-- as lab orders already do (migration 067).
-- ============================================================

ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS payment_reference text;
ALTER TABLE public.prescription_orders ADD COLUMN IF NOT EXISTS payment_reference text;

CREATE TABLE IF NOT EXISTS public.payment_exceptions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference      text NOT NULL UNIQUE,          -- Paystack transaction reference
  amount         numeric(12,2) NOT NULL,         -- naira
  kind           text NOT NULL CHECK (kind IN ('booking', 'prescription_order', 'investigation_order', 'unknown')),
  record_id      uuid,                           -- the booking or order it was for
  patient_id     uuid REFERENCES public.users(id) ON DELETE SET NULL,
  customer_email text,
  reason         text NOT NULL,
  status         text NOT NULL DEFAULT 'refund_due' CHECK (status IN ('refund_due', 'refunded', 'resolved')),
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  resolved_at    timestamptz,
  resolved_by    uuid REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS payment_exceptions_open_idx ON public.payment_exceptions (created_at DESC) WHERE status = 'refund_due';

-- Only the service role (webhook, admin pages) reads or writes it
ALTER TABLE public.payment_exceptions ENABLE ROW LEVEL SECURITY;

-- Records one payment we couldn't apply and alerts admins. A repeated
-- webhook delivery for the same reference does nothing.
CREATE OR REPLACE FUNCTION public.record_payment_exception(
  p_reference text, p_amount numeric, p_kind text, p_record uuid, p_patient uuid, p_email text, p_reason text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO payment_exceptions (reference, amount, kind, record_id, patient_id, customer_email, reason)
  VALUES (p_reference, p_amount, p_kind, p_record, p_patient, p_email, p_reason)
  ON CONFLICT (reference) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN false; END IF;

  -- A failed alert must not lose the record
  BEGIN
    PERFORM notify_admins_details('Payment needs a refund',
      'A patient was charged but we couldn''t apply the payment. Refund it from Paystack.', '/dashboard/finance',
      CASE WHEN p_patient IS NOT NULL THEN admin_person_details('Patient', p_patient) ELSE '[]'::jsonb END || jsonb_build_array(
        jsonb_build_array('Amount', '₦' || to_char(p_amount, 'FM999,999,999.00')),
        jsonb_build_array('Reason', p_reason),
        jsonb_build_array('Paystack reference', p_reference)));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'payment exception alert failed: %', SQLERRM;
  END;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.record_payment_exception(text, numeric, text, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_exception(text, numeric, text, uuid, uuid, text, text) TO service_role;
