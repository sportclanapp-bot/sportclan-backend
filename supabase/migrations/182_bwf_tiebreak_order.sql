-- 182 · BD-12 (Dipak, 3 Dec 2026: A): the badminton "BWF" tie-break preset follows BWF GCR 16.2 / 16.3 exactly —
-- two level → the match (tie) between them; three or more → games (rubbers) difference, then points difference,
-- the match between them once two are left, then lots. The preset used to put head-to-head first for any number
-- level. A badminton tournament that holds exactly the old preset's order AND has no result yet takes the new one
-- (the BWF team order only for a team event: on a singles / doubles event that list was chosen by hand).
-- A tournament with any result keeps its order — the server refuses to re-order a table people have played to
-- (tournaments.controller, tournamentHasResult), so this does too; a parent counts its events' results.
-- Any other order an organiser chose is untouched. Safe to run twice.
UPDATE tournaments t
   SET tiebreaker_rules = CASE WHEN t.tiebreaker_rules = '["head_to_head", "score_diff", "points_diff"]'::jsonb
                               THEN '["h2h_two", "score_diff", "points_diff"]'::jsonb
                               ELSE '["h2h_two", "score_diff", "games_diff", "points_diff"]'::jsonb END
  FROM sports s
 WHERE s.id = t.sport_id
   AND s.slug = 'badminton'
   AND t.status NOT IN ('completed', 'cancelled')
   AND (t.tiebreaker_rules = '["head_to_head", "score_diff", "points_diff"]'::jsonb
        OR (t.entry_kind = 'team' AND t.tiebreaker_rules = '["head_to_head", "score_diff", "games_diff", "points_diff"]'::jsonb))
   AND NOT EXISTS (
     SELECT 1 FROM matches m
      WHERE m.voided_at IS NULL
        AND (m.status IN ('completed', 'abandoned') OR m.winner_team_id IS NOT NULL)
        AND (m.tournament_id = t.id OR m.tournament_id IN (SELECT e.id FROM tournaments e WHERE e.parent_id = t.id)));
