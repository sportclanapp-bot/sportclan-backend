-- 172 · E64-020 (E2E cricket 64, 29 Nov 2026): the venue hub locks only the matches it has taken.
--
-- Q32 made every other phone view-only for the WHOLE tournament while a hub ran, so one co-organiser
-- opening the hub at one desk froze every umpire scoring on the other grounds. The hub now records the
-- matches it has taken; other phones are refused only on those. NULL = a hub claimed before this column
-- (or by an older app): the server reads it as "every scheduled match with no umpire or scorer named".
-- Additive and idempotent; the server works without it (it falls back to the NULL rule).
ALTER TABLE tournament_hub_leases ADD COLUMN IF NOT EXISTS match_ids uuid[];

COMMENT ON COLUMN tournament_hub_leases.match_ids IS
  'E64-020: the matches this hub records (other phones only view these). NULL = scheduled matches with no umpire or scorer.';
