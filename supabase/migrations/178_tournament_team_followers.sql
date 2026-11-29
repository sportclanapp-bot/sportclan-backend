-- 178 · E64-023 (Dipak approved, Nov 2026): follow a tournament and a team.
-- A match had 🔔 Follow (match_followers, migration 034); a tournament and a team didn't. One row
-- per (tournament|team, person). Unfollowing stamps unfollowed_at (soft — the row stays) and
-- following again clears it, so there is never a second row. The server reads only rows with
-- unfollowed_at IS NULL.
--   tournament followers → each match result, the champion, the organiser's announcements
--   team followers       → that team's match results
-- Server-only (the app talks to the API): RLS on, no policies, like the other server tables.
-- Until this runs the server answers "following isn't available yet" and hides nothing else.
-- Additive, nothing existing changes. Safe to run twice.
CREATE TABLE IF NOT EXISTS tournament_followers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  unfollowed_at timestamptz,
  UNIQUE (tournament_id, user_id)
);
-- Who follows (the notices read the live ones); what one person follows.
CREATE INDEX IF NOT EXISTS idx_tournament_followers_live ON tournament_followers (tournament_id) WHERE unfollowed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tournament_followers_user ON tournament_followers (user_id);

CREATE TABLE IF NOT EXISTS team_followers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id       uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  unfollowed_at timestamptz,
  UNIQUE (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_team_followers_live ON team_followers (team_id) WHERE unfollowed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_team_followers_user ON team_followers (user_id);

ALTER TABLE tournament_followers ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_followers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_followers FROM PUBLIC;
REVOKE ALL ON team_followers FROM PUBLIC;
DO $$
DECLARE pub_roles text;
BEGIN
  SELECT string_agg(quote_ident(rolname), ', ') INTO pub_roles FROM pg_roles WHERE rolname IN ('anon', 'authenticated');
  IF pub_roles IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON tournament_followers FROM ' || pub_roles;
    EXECUTE 'REVOKE ALL ON team_followers FROM ' || pub_roles;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT ALL ON tournament_followers TO service_role';
    EXECUTE 'GRANT ALL ON team_followers TO service_role';
  END IF;
  -- Like match_followers (migration 147): a row removed by a cascade is archived, never lost.
  IF to_regprocedure('archive_deleted_row()') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS archive_on_delete ON public.tournament_followers';
    EXECUTE 'CREATE TRIGGER archive_on_delete BEFORE DELETE ON public.tournament_followers FOR EACH ROW EXECUTE FUNCTION archive_deleted_row()';
    EXECUTE 'DROP TRIGGER IF EXISTS archive_on_delete ON public.team_followers';
    EXECUTE 'CREATE TRIGGER archive_on_delete BEFORE DELETE ON public.team_followers FOR EACH ROW EXECUTE FUNCTION archive_deleted_row()';
  END IF;
END
$$;
