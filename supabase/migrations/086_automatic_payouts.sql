-- ============================================================
-- 086: Automatic provider payouts
--
-- Patients pay StreetdocMD through Paystack. A completed visit adds the
-- provider's share (bookings.net_payout) to their wallet (migration 081).
-- Until now a provider asked for a withdrawal and an admin approved it.
--
-- Now an hourly job calls the admin site's /api/payouts/auto, which sends
-- each provider's whole available wallet to their bank account as a Paystack
-- transfer, the same way the Approve button does. Only the provider's share
-- leaves: StreetdocMD's commission stays in the Paystack balance.
--
-- payout_config (service role only):
--   auto_payouts_enabled  'true' / 'false'. Off until Transfers are enabled
--                         on the Paystack account; turned off automatically
--                         when Paystack refuses a transfer for a reason that
--                         isn't one provider's bank details
--   min_amount            smallest payout, in naira (default 1000)
--   run_url               the admin site's endpoint
--   cron_secret           sent by the job, checked by the endpoint
--   paused_reason         why it was turned off automatically
--   last_alert_at         admins are told about a low balance at most daily
-- ============================================================

CREATE TABLE IF NOT EXISTS public.payout_config (
  key   text PRIMARY KEY,
  value text
);
ALTER TABLE public.payout_config ENABLE ROW LEVEL SECURITY;

INSERT INTO public.payout_config (key, value) VALUES
  ('auto_payouts_enabled', 'false'),
  ('min_amount', '1000'),
  ('run_url', 'https://admin.streetdocmd.com/api/payouts/auto'),
  ('cron_secret', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  ('paused_reason', NULL),
  ('last_alert_at', NULL)
ON CONFLICT (key) DO NOTHING;

-- Payouts the job made, as opposed to ones a provider asked for
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS auto boolean NOT NULL DEFAULT false;

-- notify_withdrawal (081): no "Payout requested" alert for automatic payouts
CREATE OR REPLACE FUNCTION public.notify_withdrawal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_amt text := '₦' || to_char(NEW.amount, 'FM999,999,999');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.auto THEN RETURN NULL; END IF;
    PERFORM notify_admins_details('Payout requested', 'A provider asked to withdraw ' || v_amt || '.', '/dashboard/finance',
      admin_person_details('Provider', provider_user(NEW.provider_id)) || jsonb_build_array(
        jsonb_build_array('Amount', v_amt),
        jsonb_build_array('Bank', NEW.bank_name),
        jsonb_build_array('Account name', NEW.account_name),
        jsonb_build_array('Account ending', right(NEW.account_number, 4))));
    RETURN NULL;
  END IF;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NULL; END IF;
  CASE NEW.status
    WHEN 'approved' THEN
      PERFORM notify(provider_user(NEW.provider_id), 'payments', 'Payout on its way', v_amt || ' is being sent to your bank account. Most transfers arrive within minutes.', '/dashboard/earnings', 'provider');
    WHEN 'processed' THEN
      PERFORM notify(provider_user(NEW.provider_id), 'payments', 'Payout sent', v_amt || ' has arrived in your bank account.', '/dashboard/earnings', 'provider');
    WHEN 'failed' THEN
      PERFORM notify(provider_user(NEW.provider_id), 'payments', 'Payout failed', 'We couldn''t send ' || v_amt || ', so it''s back in your wallet. Check your bank details and try again.', '/dashboard/earnings', 'provider');
    ELSE NULL;
  END CASE;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '% failed: %', TG_NAME, SQLERRM;
  RETURN NULL;
END;
$function$;

-- Hourly, only while automatic payouts are on
DO $$ BEGIN PERFORM cron.unschedule('auto-payouts'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
SELECT cron.schedule('auto-payouts', '7 * * * *', $$
  SELECT net.http_post(
    url := (SELECT value FROM public.payout_config WHERE key = 'run_url'),
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT value FROM public.payout_config WHERE key = 'cron_secret'))
  )
  WHERE (SELECT value FROM public.payout_config WHERE key = 'auto_payouts_enabled') = 'true';
$$);

-- Lets the payout endpoint (service role) alert admins
CREATE OR REPLACE FUNCTION public.payout_alert(p_title text, p_body text, p_provider uuid DEFAULT NULL, p_detail text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM notify_admins_details(p_title, p_body, '/dashboard/finance',
    CASE WHEN p_provider IS NOT NULL THEN admin_person_details('Provider', provider_user(p_provider)) ELSE '[]'::jsonb END
    || CASE WHEN p_detail IS NOT NULL THEN jsonb_build_array(jsonb_build_array('Details', p_detail)) ELSE '[]'::jsonb END);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'payout_alert failed: %', SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.payout_alert(text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payout_alert(text, text, uuid, text) TO service_role;
GRANT ALL ON public.payout_config TO service_role;
