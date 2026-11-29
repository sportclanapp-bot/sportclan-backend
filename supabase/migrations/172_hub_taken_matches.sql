-- 172 · E64-020 (E2E cricket 64, 29 Nov 2026): the venue hub locks only the matches it has taken.
--
-- Q32 made every other phone view-only for the WHOLE tournament while a hub ran, so one co-organiser
-- opening the hub at one desk froze every umpire scoring on the other grounds. Now a hub takes, at the
-- moment of each write, every SCHEDULED match with no umpire or scorer named — plus the matches its
-- phone took on purpose (match_ids), minus the ones it gave back (returned_ids). Other phones are
-- refused only on those. NULL / empty = no choices made (the rule alone). Additive and idempotent;
-- the server works without these columns (the rule alone applies).
ALTER TABLE tournament_hub_leases ADD COLUMN IF NOT EXISTS match_ids uuid[];
ALTER TABLE tournament_hub_leases ADD COLUMN IF NOT EXISTS returned_ids uuid[];

COMMENT ON COLUMN tournament_hub_leases.match_ids IS
  'E64-020: matches this hub took on purpose (other phones only view them), on top of the rule: scheduled with no umpire or scorer.';
COMMENT ON COLUMN tournament_hub_leases.returned_ids IS
  'E64-020: matches this hub gave back to their own scorers (the rule would otherwise give them to the hub).';
