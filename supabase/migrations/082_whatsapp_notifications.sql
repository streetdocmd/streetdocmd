-- ============================================================
-- 082: WhatsApp as a notification channel, next to email and push
--
-- * Important categories (visits, orders, payments, account, admin) are
--   raised with 'whatsapp' in their channels. Reviews stay email and push.
-- * Nobody gets WhatsApp until they turn it on (users.whatsapp_opt_in_at),
--   as WhatsApp's policy and the NDPA require. Each change is logged in
--   consent_log. Replying STOP on WhatsApp turns it off again.
-- * Sending is a template message from the send-notification Edge Function
--   through Meta's WhatsApp Cloud API. Delivery receipts and replies arrive
--   at the whatsapp-webhook Edge Function.
-- * Off until notification_config.whatsapp_enabled is 'true', which is set
--   once the Meta account, number and template are approved.
-- ============================================================

-- ── Columns ─────────────────────────────────────────────────
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS whatsapp_status     text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS whatsapp_message_id text;
CREATE INDEX IF NOT EXISTS notifications_whatsapp_message_idx
  ON public.notifications (whatsapp_message_id) WHERE whatsapp_message_id IS NOT NULL;

-- When the user agreed to WhatsApp updates; null means off
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS whatsapp_opt_in_at timestamptz;

INSERT INTO public.notification_config (key, value) VALUES ('whatsapp_enabled', 'false')
ON CONFLICT (key) DO NOTHING;

-- ── consent_log: a 'whatsapp' consent type ──────────────────
ALTER TABLE public.consent_log DROP CONSTRAINT IF EXISTS consent_log_consent_type_check;
ALTER TABLE public.consent_log
  ADD CONSTRAINT consent_log_consent_type_check CHECK (consent_type IN (
    'core', 'care_team', 'facility', 'location',
    'marketing', 'uploads', 'family_member',
    'terms_of_service', 'privacy_policy', 'whatsapp'
  )) NOT VALID;

-- ── Phone numbers in WhatsApp's format ──────────────────────
-- users.phone holds both 08012345678 and +2348012345678. WhatsApp wants
-- digits with the country code: 2348012345678.
CREATE OR REPLACE FUNCTION public.phone_whatsapp_digits(p text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN d = '' THEN NULL
    WHEN d ~ '^0[0-9]{10}$' THEN '234' || substr(d, 2)
    WHEN d ~ '^2340[0-9]{10}$' THEN '234' || substr(d, 5)
    ELSE d END
  FROM (SELECT regexp_replace(COALESCE(p, ''), '[^0-9]', '', 'g') AS d) x
$$;

-- ── notify(): important categories also go to WhatsApp ──────
-- Same signature as 065, so every existing caller picks this up.
CREATE OR REPLACE FUNCTION public.notify(
  p_user uuid, p_category text, p_title text, p_body text,
  p_link text, p_app text, p_channels text[] DEFAULT '{email,push}', p_data jsonb DEFAULT '{}'
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_channels text[] := COALESCE(p_channels, '{email,push}');
BEGIN
  IF p_user IS NULL THEN RETURN; END IF;
  IF p_category IN ('visits', 'orders', 'payments', 'account', 'admin')
     AND NOT ('whatsapp' = ANY (v_channels))
     AND (v_channels && ARRAY['email', 'push']) THEN
    v_channels := v_channels || 'whatsapp'::text;
  END IF;
  INSERT INTO notifications (user_id, category, title, body, link, app, channels, data)
  VALUES (p_user, p_category, p_title, p_body, p_link, p_app, v_channels, p_data);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify failed: %', SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.notify(uuid, text, text, text, text, text, text[], jsonb) FROM PUBLIC, anon, authenticated;

-- ── The signed-in user's WhatsApp setting ───────────────────
CREATE OR REPLACE FUNCTION public.whatsapp_settings()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'available', COALESCE((SELECT value = 'true' FROM notification_config WHERE key = 'whatsapp_enabled'), false),
    'on', u.whatsapp_opt_in_at IS NOT NULL,
    'phone', u.phone
  )
  FROM users u WHERE u.id = (SELECT auth.uid())
$$;

CREATE OR REPLACE FUNCTION public.set_whatsapp_updates(p_on boolean, p_context text DEFAULT 'settings')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user uuid := (SELECT auth.uid());
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not signed in'; END IF;
  IF p_on AND NOT COALESCE((SELECT value = 'true' FROM notification_config WHERE key = 'whatsapp_enabled'), false) THEN
    RAISE EXCEPTION 'WhatsApp updates are not available yet';
  END IF;

  UPDATE users SET whatsapp_opt_in_at = CASE WHEN p_on THEN COALESCE(whatsapp_opt_in_at, now()) ELSE NULL END
  WHERE id = v_user;
  INSERT INTO consent_log (patient_id, consent_type, action, policy_version, context)
  VALUES (v_user, 'whatsapp', CASE WHEN p_on THEN 'granted' ELSE 'withdrawn' END, 'whatsapp-v1', left(COALESCE(p_context, 'settings'), 60));
  RETURN public.whatsapp_settings();
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_settings() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_whatsapp_updates(boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_settings() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_whatsapp_updates(boolean, text) TO authenticated;

-- ── Used by the webhook: STOP / START replies by phone number ──
CREATE OR REPLACE FUNCTION public.whatsapp_set_by_phone(p_digits text, p_on boolean)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  n int := 0;
BEGIN
  FOR r IN SELECT id FROM users WHERE public.phone_whatsapp_digits(phone) = public.phone_whatsapp_digits(p_digits) LOOP
    UPDATE users SET whatsapp_opt_in_at = CASE WHEN p_on THEN COALESCE(whatsapp_opt_in_at, now()) ELSE NULL END
    WHERE id = r.id;
    INSERT INTO consent_log (patient_id, consent_type, action, policy_version, context)
    VALUES (r.id, 'whatsapp', CASE WHEN p_on THEN 'granted' ELSE 'withdrawn' END, 'whatsapp-v1', 'whatsapp_reply');
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_set_by_phone(text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_set_by_phone(text, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.phone_whatsapp_digits(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.phone_whatsapp_digits(text) TO authenticated, service_role;
