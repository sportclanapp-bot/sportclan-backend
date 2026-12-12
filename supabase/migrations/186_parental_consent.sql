-- ===========================================================================
-- 186 · PD-5 parent approval for under-18 users (Dipak, 4 Dec 2026; built 12 Dec 2026)
--
-- DPDP Act 2023 + DPDP Rules 2025, Rule 10 (verifiable parental consent). An account whose date of birth makes it
-- under 18 asks a parent (by the parent's mobile); the parent approves on their own account with an OTP to their own
-- number, or withdraws later. Until approved the child's account is limited (the server's rule, behind
-- PARENT_APPROVAL_ENFORCED=on).
--
--   parental_consents        one row a child: who was asked, the state now (pending / approved / withdrawn)
--   parental_consent_events  append-only log: every request, approval and withdrawal (parent, time, method)
--
-- The log has no foreign key on purpose: it is the evidence of consent and must outlive an account purge.
-- New tables only; no existing data changed. Safe to run twice.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.parental_consents (
  child_id        uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  parent_phone    text NOT NULL,
  parent_id       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'withdrawn')),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  approved_at     timestamptz,
  withdrawn_at    timestamptz,
  method          text,
  consent_version text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS parental_consents_parent_phone_idx ON public.parental_consents (parent_phone);

CREATE TABLE IF NOT EXISTS public.parental_consent_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id           uuid NOT NULL,
  parent_id          uuid,
  parent_phone       text NOT NULL,
  action             text NOT NULL CHECK (action IN ('requested', 'approved', 'withdrawn')),
  method             text,
  consent_version    text,
  adult_confirmed    boolean,
  guardian_confirmed boolean,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS parental_consent_events_child_idx ON public.parental_consent_events (child_id, created_at);

-- The app never reads these directly (the server uses the service role): RLS on, no policies.
ALTER TABLE public.parental_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parental_consent_events ENABLE ROW LEVEL SECURITY;

-- Append-only log: no UPDATE / DELETE of a logged event, whoever asks.
CREATE OR REPLACE FUNCTION public.parental_consent_events_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'parental_consent_events is append-only';
END;
$$;
DROP TRIGGER IF EXISTS parental_consent_events_no_change ON public.parental_consent_events;
CREATE TRIGGER parental_consent_events_no_change
  BEFORE UPDATE OR DELETE ON public.parental_consent_events
  FOR EACH ROW EXECUTE FUNCTION public.parental_consent_events_append_only();
