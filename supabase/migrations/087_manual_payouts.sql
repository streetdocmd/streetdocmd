-- ============================================================
-- 087: Payouts paid by hand
--
-- An admin can pay a provider's withdrawal outside the app (a transfer from
-- the company bank account) and mark it paid. It then counts as 'processed'
-- like a Paystack payout, so the wallet and Finance stay right and the
-- provider is told it has arrived. The bank's reference is kept.
-- ============================================================
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS paid_manually boolean NOT NULL DEFAULT false;
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS manual_reference text;
