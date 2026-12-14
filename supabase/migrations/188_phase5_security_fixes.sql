-- ===========================================================================
-- 188 · Phase 5 security fixes (Dipak, 12 Dec 2026: SEC-W-1 … SEC-W-11 accepted as written)
--
-- Run AFTER 186_parental_consent.sql. New columns / widened checks only; no existing row changed. Safe to run twice.
-- The server needs this file before the matching backend deploy (the new columns are written).
-- Order on the launch checklist: 186, then 188, then the backend deploy.
--
-- Audit N1 (13 Dec 2026): one transaction, and a first check that 186 has run — run alone, 188 used to fail at its
-- first line and, without stop-on-error, half-apply (tournament_invites and proposed_by made, every parental part
-- refused). Now it refuses up front ("run 186_parental_consent.sql first") and changes nothing.
-- ===========================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.parental_consents') IS NULL OR to_regclass('public.parental_consent_events') IS NULL THEN
    RAISE EXCEPTION 'run 186_parental_consent.sql first: 188 needs public.parental_consents and public.parental_consent_events. Nothing was changed.';
  END IF;
END $$;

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
-- Re-audit round 8 N3: 'adult_confirmed' — someone who turned 18 on SportClan lifts the limits themself ("I'm 18 now");
-- the limits never lift by the calendar alone (a profile appearing on the 18th birthday told the date).
ALTER TABLE public.parental_consent_events ADD CONSTRAINT parental_consent_events_action_check
  CHECK (action IN ('requested', 'approved', 'withdrawn', 'declined', 'adult_confirmed'));

-- SEC-W-1 (S-2): an organiser who doesn't run a team no longer adds accounts to it in bulk — each is a join
-- request the captain / co-captain approves, marked with who suggested it (null = the player asked themselves).
ALTER TABLE public.team_join_requests ADD COLUMN IF NOT EXISTS proposed_by uuid REFERENCES public.users(id) ON DELETE SET NULL;

-- SEC-W-8 (S-21) and SEC-W-4 (S-11): what an organiser or a captain used to do to someone else's account without
-- their say is now an invitation that person accepts or declines:
--   kind 'entry'     an organiser enters a team they don't run   → its captain / co-captain accepts (team_id), or
--                    bulk-teams names a captain with no such team → that captain accepts, and only then is the team
--                    made in their name (team_id null; team_name / short_name kept here)
--   kind 'official'  an organiser names a tournament official    → the person accepts the role (role)
--   kind 'organiser' the creator names a co-organiser            → the person accepts
--   kind 'squad'     a captain / organiser puts an account from outside the team's roster in its tournament squad
--                    → the player accepts (team_id, jersey_number, position)
--   kind 'eligibility' SEC-W-3b (audit B1): someone else's check met this player's PRIVATE birth date in an
--                    age-limited event → the player checks it themselves (accepted = they fit; also written, already
--                    accepted, when a player's own check passed); `options` holds the add it completes
-- `options` holds what the accept replays (a late entry's mode). One pending invite per (kind, tournament, person,
-- team). RLS on, no policies: only the server reads it.
CREATE TABLE IF NOT EXISTS public.tournament_invites (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          text NOT NULL CHECK (kind IN ('entry', 'official', 'organiser', 'squad', 'eligibility')),
  tournament_id uuid NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  team_id       uuid REFERENCES public.teams(id) ON DELETE CASCADE,
  team_name     text,
  short_name    text,
  role          text,
  jersey_number integer,
  position      text,
  options       jsonb,
  invited_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS tournament_invites_one_pending
  ON public.tournament_invites (kind, tournament_id, user_id, COALESCE(team_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(role, ''))
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS tournament_invites_user_idx ON public.tournament_invites (user_id, status);
CREATE INDEX IF NOT EXISTS tournament_invites_team_idx ON public.tournament_invites (team_id, status);
CREATE INDEX IF NOT EXISTS tournament_invites_tournament_idx ON public.tournament_invites (tournament_id, status);
ALTER TABLE public.tournament_invites ENABLE ROW LEVEL SECURITY;
-- (a copy of this table made by an earlier draft of 188: its kind check takes 'eligibility' too)
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.tournament_invites'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%kind%' LOOP
    EXECUTE format('ALTER TABLE public.tournament_invites DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE public.tournament_invites ADD CONSTRAINT tournament_invites_kind_check
  CHECK (kind IN ('entry', 'official', 'organiser', 'squad', 'eligibility'));
CREATE INDEX IF NOT EXISTS tournament_invites_fit_idx ON public.tournament_invites (tournament_id, kind, status, user_id);

-- SEC-W-3d (re-audit B1-b, 14 Dec 2026): a team tie's "pairs N+ combined" match read both players' birth dates and
-- stated the pair's sum to whoever set the order. Now a birth date that isn't the setter's to read isn't checked by
-- them: that player confirms the pairing — a row here (request = the order as sent, replayed with them as the one
-- acting; detail = the matches and partners they're told about). One waiting ask per (match, side, player); an order
-- set again cancels the waiting ones. RLS on, no policies: only the server reads it.
CREATE TABLE IF NOT EXISTS public.tie_fit_asks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id    uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  side        text NOT NULL CHECK (side IN ('A', 'B')),
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  asked_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  request     jsonb NOT NULL,
  detail      jsonb,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS tie_fit_asks_one_pending ON public.tie_fit_asks (match_id, side, user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS tie_fit_asks_match_idx ON public.tie_fit_asks (match_id, side, status);
CREATE INDEX IF NOT EXISTS tie_fit_asks_user_idx ON public.tie_fit_asks (user_id, status);
ALTER TABLE public.tie_fit_asks ENABLE ROW LEVEL SECURITY;

-- SEC-W-3 root fix (Dipak's decision, 14 Dec 2026): a date of birth is the person's own to change freely only in their
-- first 7 days (a typo fix); after that a change is a REQUEST an admin approves. A row here is one request: the date
-- it was made against (current_dob, null when there was none), the date asked for, and the admin's answer. One
-- waiting request a person (a new one replaces it). RLS on, no policies: only the server reads it.
CREATE TABLE IF NOT EXISTS public.dob_change_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  current_dob    date,
  requested_dob  date NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  decided_by     uuid REFERENCES public.users(id) ON DELETE SET NULL
);
-- AD-DOB-COOLDOWN (Dipak, 15 Dec 2026): one approved change per 30 days; an admin's approval inside the window needs an
-- override with a reason, kept here (and in admin_actions).
ALTER TABLE public.dob_change_requests ADD COLUMN IF NOT EXISTS override_reason text;
CREATE UNIQUE INDEX IF NOT EXISTS dob_change_requests_one_pending ON public.dob_change_requests (user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS dob_change_requests_status_idx ON public.dob_change_requests (status, created_at);
ALTER TABLE public.dob_change_requests ENABLE ROW LEVEL SECURITY;

COMMIT;
