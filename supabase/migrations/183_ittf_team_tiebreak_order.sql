-- 183 · F-T-1 (table tennis Phase 2, 4 Dec 2026): ITTF Regulations 3.7.5.4 — in a team event, players level on match
-- points are ranked on the matches between them: match points, then individual matches (rubbers) won ÷ lost, then GAMES
-- won ÷ lost, then points won ÷ lost. The app's "ITTF" preset had no games step, so a team event went rubbers → points.
-- A table tennis TEAM tournament that holds exactly the old ITTF order AND has no result yet takes the new one (with
-- the games step). Singles / doubles keep theirs (their score is games already). A tournament with any result keeps
-- its order — the server refuses to re-order a table people have played to (tournamentHasResult), so this does too;
-- a parent counts its events' results. Any other order an organiser chose is untouched. Safe to run twice.
UPDATE tournaments t
   SET tiebreaker_rules = '["head_to_head", "h2h_score_ratio", "h2h_games_ratio", "h2h_points_ratio"]'::jsonb
  FROM sports s
 WHERE s.id = t.sport_id
   AND s.slug = 'table-tennis'
   AND t.entry_kind = 'team'
   AND t.status NOT IN ('completed', 'cancelled')
   AND t.tiebreaker_rules = '["head_to_head", "h2h_score_ratio", "h2h_points_ratio"]'::jsonb
   AND NOT EXISTS (
     SELECT 1 FROM matches m
      WHERE m.voided_at IS NULL
        AND (m.status IN ('completed', 'abandoned') OR m.winner_team_id IS NOT NULL)
        AND (m.tournament_id = t.id OR m.tournament_id IN (SELECT e.id FROM tournaments e WHERE e.parent_id = t.id)));
