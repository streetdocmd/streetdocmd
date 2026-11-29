-- 081: wallets always match the records, and payouts go out through Paystack.
--
-- 1. providers.wallet_balance was a running total: the app added a visit's
--    payout when its notes were submitted and took a withdrawal off when an
--    admin approved it. Anything else (a visit deleted, refunded or edited)
--    left it wrong, as after the test data clean-up. It is now always
--
--        completed visits' net_payout  -  withdrawals not failed
--
--    recalculated by triggers whenever either side changes. A withdrawal
--    reserves its amount from the moment it is requested, so requests can't
--    add up to more than the provider has, and a failed payout returns it.
--    Any direct write to wallet_balance (older app versions) is overridden
--    with the correct figure.
--
-- 2. Withdrawals record the Paystack transfer: 'approved' now means "sent to
--    Paystack, waiting for the bank"; 'processed' means Paystack confirmed it
--    arrived (transfer.success webhook); 'failed' means it didn't.

-- ── 1. Derived wallet ───────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION provider_wallet_amount(p_provider_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    coalesce((SELECT sum(net_payout) FROM bookings
              WHERE provider_id = p_provider_id AND status = 'completed'), 0)
  - coalesce((SELECT sum(amount) FROM withdrawals
              WHERE provider_id = p_provider_id AND status <> 'failed'), 0);
$$;

-- Whatever is written to wallet_balance, store the real figure
CREATE OR REPLACE FUNCTION providers_wallet_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  NEW.wallet_balance := provider_wallet_amount(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS providers_wallet_guard ON providers;
CREATE TRIGGER providers_wallet_guard
  BEFORE UPDATE OF wallet_balance ON providers
  FOR EACH ROW EXECUTE FUNCTION providers_wallet_guard();

CREATE OR REPLACE FUNCTION refresh_provider_wallet(p_provider_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  -- The guard trigger replaces the value with the real balance
  UPDATE providers SET wallet_balance = 0 WHERE id = p_provider_id;
$$;

-- Kept for existing callers (visit note submissions, the old approve route).
-- The amount is ignored: the balance is recalculated from the records.
CREATE OR REPLACE FUNCTION increment_wallet(p_provider_id uuid, p_amount numeric)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT refresh_provider_wallet(p_provider_id);
$$;

CREATE OR REPLACE FUNCTION bookings_refresh_wallet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.provider_id IS NOT NULL
     AND (OLD.status = 'completed' OR (TG_OP = 'UPDATE' AND NEW.status = 'completed')) THEN
    PERFORM refresh_provider_wallet(OLD.provider_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.provider_id IS NOT NULL AND NEW.status = 'completed'
     AND (TG_OP = 'INSERT' OR NEW.provider_id IS DISTINCT FROM OLD.provider_id) THEN
    PERFORM refresh_provider_wallet(NEW.provider_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS bookings_refresh_wallet ON bookings;
CREATE TRIGGER bookings_refresh_wallet
  AFTER INSERT OR DELETE OR UPDATE OF status, net_payout, provider_id ON bookings
  FOR EACH ROW EXECUTE FUNCTION bookings_refresh_wallet();

CREATE OR REPLACE FUNCTION withdrawals_refresh_wallet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN PERFORM refresh_provider_wallet(OLD.provider_id); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.provider_id IS DISTINCT FROM OLD.provider_id) THEN
    PERFORM refresh_provider_wallet(NEW.provider_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS withdrawals_refresh_wallet ON withdrawals;
CREATE TRIGGER withdrawals_refresh_wallet
  AFTER INSERT OR DELETE OR UPDATE OF status, amount, provider_id ON withdrawals
  FOR EACH ROW EXECUTE FUNCTION withdrawals_refresh_wallet();

-- Correct every wallet now (the guard trigger supplies each real balance)
UPDATE providers SET wallet_balance = 0;

-- ── 2. Paystack transfer details on withdrawals ─────────────────────────────

ALTER TABLE withdrawals
  ADD COLUMN IF NOT EXISTS paystack_transfer_code text,
  ADD COLUMN IF NOT EXISTS paystack_recipient_code text,
  ADD COLUMN IF NOT EXISTS failure_reason text;

-- 'approved' now means the transfer is on its way, not "will be sent later"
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
