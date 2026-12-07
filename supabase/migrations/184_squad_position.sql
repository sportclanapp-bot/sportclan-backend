-- 184 · FB-7 B (football Phase 2, Dipak 4 Dec 2026): an optional playing position per squad player (GK, DEF, MID,
-- FWD), set by the team's captain or the organiser with the shirt number. Shown on the squad and the line-up, and
-- used for the award pick lists (Best goalkeeper …). Clean sheets stay by team. Additive: a new nullable column, no
-- data changed. Safe to run twice.
ALTER TABLE tournament_squads ADD COLUMN IF NOT EXISTS position text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tournament_squads_position_ok') THEN
    ALTER TABLE tournament_squads ADD CONSTRAINT tournament_squads_position_ok CHECK (position IS NULL OR position IN ('GK', 'DEF', 'MID', 'FWD'));
  END IF;
END $$;
NOTIFY pgrst, 'reload schema';
