-- ===========================================================================
-- 188 · Phase 5 security fixes (Dipak, 12 Dec 2026: SEC-W-1 … SEC-W-11 accepted as written)
--
-- Run AFTER 186_parental_consent.sql. New columns / widened checks only; no existing row changed. Safe to run twice.
-- The server needs this file before the matching backend deploy (the new columns are written).
-- ===========================================================================

-- SEC-W-5 (S-18): the approving account's age is logged with every approval (the evidence row).
ALTER TABLE public.parental_consent_events ADD COLUMN IF NOT EXISTS approver_account_created_at timestamptz;
ALTER TABLE public.parental_consent_events ADD COLUMN IF NOT EXISTS approver_account_age_days integer;
