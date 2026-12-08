-- ===========================================================================
-- 185 · voided-live gaps (Dipak, 8 Dec 2026) · finalize_match refuses a voided match
--
-- A match voided while live can't be completed (the server reads voided_at first and answers 409
-- MATCH_VOIDED). But that read is before the transaction: a void that lands between it and
-- finalize_match let the completion move ratings / records, write rating_history and send the
-- result notice for a match that counts for nobody. finalize_match now reads voided_at under its
-- row lock (the void's own write takes the same lock) and applies nothing for a voided match:
-- {applied: false, voided: true}. This recreates finalize_match (161 body, the lock line + one
-- check added). No data changed. Safe to run twice.
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.finalize_match(p_match_id uuid, p_results jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_status text;
  v_voided timestamptz;
  v_now    timestamptz := COALESCE((p_results->>'now')::timestamptz, now());
  v_winner uuid := NULLIF(p_results->>'winner_team_id','')::uuid;
  v_match  matches;
  p        jsonb;
  v_uid    uuid;
  v_sport  uuid;
  v_delta  numeric;
  v_win    int;
  v_loss   int;
  v_draw   int;
  v_old    numeric;
  v_new    numeric;
BEGIN
  -- SC-124 CAS: lock the match + re-check it's still non-terminal (no double-apply).
  SELECT status, voided_at INTO v_status, v_voided FROM matches WHERE id = p_match_id FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'finalize_match: match % not found', p_match_id;
  END IF;
  -- 185 · a match voided while this completion was on its way counts for nobody: nothing is applied.
  IF v_voided IS NOT NULL THEN
    SELECT * INTO v_match FROM matches WHERE id = p_match_id;
    RETURN jsonb_build_object('applied', false, 'voided', true, 'match', to_jsonb(v_match));
  END IF;
  IF v_status IN ('completed','abandoned','cancelled') THEN
    SELECT * INTO v_match FROM matches WHERE id = p_match_id;
    RETURN jsonb_build_object('applied', false, 'match', to_jsonb(v_match));
  END IF;

  -- SC-131: apply per-player DELTAS additively, in DETERMINISTIC user_id order.
  FOR p IN
    SELECT value FROM jsonb_array_elements(COALESCE(p_results->'profiles', '[]'::jsonb)) value
    ORDER BY value->>'user_id'
  LOOP
    v_uid   := (p->>'user_id')::uuid;
    v_sport := (p->>'sport_id')::uuid;
    v_delta := COALESCE((p->>'rating_delta')::numeric, 0);
    v_win   := COALESCE((p->>'win_inc')::int, 0);
    v_loss  := COALESCE((p->>'loss_inc')::int, 0);
    v_draw  := COALESCE((p->>'draw_inc')::int, 0);

    -- Ensure the profile exists (default rating) so the FOR UPDATE below locks a row.
    INSERT INTO user_sport_profiles (user_id, sport_id)
    VALUES (v_uid, v_sport)
    ON CONFLICT (user_id, sport_id) DO NOTHING;

    -- Lock + read the EXACT current rating (serializes this player's concurrent completions).
    SELECT rating INTO v_old FROM user_sport_profiles
      WHERE user_id = v_uid AND sport_id = v_sport FOR UPDATE;

    v_new := GREATEST(100, v_old + v_delta);

    UPDATE user_sport_profiles SET
      rating         = v_new,
      matches_played = matches_played + 1,
      wins           = wins   + v_win,
      losses         = losses + v_loss,
      draws          = draws  + v_draw,
      last_match_at  = v_now,
      updated_at     = v_now
    WHERE user_id = v_uid AND sport_id = v_sport;

    -- rating_history with the EXACT pre-update rating (correct even under the floor clamp).
    INSERT INTO rating_history (user_id, sport_id, match_id, old_rating, new_rating, delta)
    -- 161 / N-R7-137: the change that really happened (the floor may have cut the Elo delta).
    VALUES (v_uid, v_sport, p_match_id, v_old, v_new, v_new - v_old);
  END LOOP;

  UPDATE matches
     SET status = 'completed', winner_team_id = v_winner, updated_at = v_now
   WHERE id = p_match_id
   RETURNING * INTO v_match;

  RETURN jsonb_build_object('applied', true, 'match', to_jsonb(v_match));
END;
$function$;

NOTIFY pgrst, 'reload schema';
