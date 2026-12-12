-- ===========================================================================
-- 188 · Phase 5 security fixes (Dipak, 12 Dec 2026: SEC-W-1 … SEC-W-11 accepted as written)
--
-- Run AFTER 186_parental_consent.sql. New columns / widened checks only; no existing row changed. Safe to run twice.
-- The server needs this file before the matching backend deploy (the new columns are written).
-- ===========================================================================

-- SEC-W-5 (S-18): the approving account's age is logged with every approval (the evidence row).
ALTER TABLE public.parental_consent_events ADD COLUMN IF NOT EXISTS approver_account_created_at timestamptz;
ALTER TABLE public.parental_consent_events ADD COLUMN IF NOT EXISTS approver_account_age_days integer;

-- SEC-W-6 (S-19): "withdraw" on a PENDING request is a decline — the child is told and can name another number;
-- only withdrawing an approved account locks it. A new status ('declined', with declined_at) and a new log action.
ALTER TABLE public.parental_consents ADD COLUMN IF NOT EXISTS declined_at timestamptz;
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.parental_consents'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%status%' LOOP
    EXECUTE format('ALTER TABLE public.parental_consents DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.parental_consent_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%action%' LOOP
    EXECUTE format('ALTER TABLE public.parental_consent_events DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE public.parental_consents ADD CONSTRAINT parental_consents_status_check
  CHECK (status IN ('pending', 'approved', 'withdrawn', 'declined'));
ALTER TABLE public.parental_consent_events ADD CONSTRAINT parental_consent_events_action_check
  CHECK (action IN ('requested', 'approved', 'withdrawn', 'declined'));

-- SEC-W-1 (S-2): an organiser who doesn't run a team no longer adds accounts to it in bulk — each is a join
-- request the captain / co-captain approves, marked with who suggested it (null = the player asked themselves).
ALTER TABLE public.team_join_requests ADD COLUMN IF NOT EXISTS proposed_by uuid REFERENCES public.users(id) ON DELETE SET NULL;
