-- 180 · P2C-6 / P2C-7 / P2C-8 (Dipak, 1 Dec 2026): a tournament's change history.
-- One row per change an organiser (or the server for them) makes to a tournament after its draw: a result
-- corrected (P2C-6; `before` keeps the match as it stood — events, score, winner — so a correction can be
-- cancelled), a result questioned and decided (P2C-7), fixtures moved, points adjusted, a team replaced, the
-- tournament handed over (P2C-8 lists them). `public` = everyone sees it (result and fixture changes, P2C-8 B);
-- otherwise organisers only. `closed_at` / `outcome` close an open correction or question.
-- Server-only (the app talks to the API): RLS on, no policies, like the other server tables.
-- Until this runs the server answers "history isn't available yet" for these features and hides nothing else.
-- Additive, nothing existing changes. Safe to run twice.
CREATE TABLE IF NOT EXISTS tournament_changes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  match_id      uuid REFERENCES matches(id) ON DELETE SET NULL,
  kind          text NOT NULL,
  actor_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  reason        text,
  before        jsonb,
  after         jsonb,
  public        boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  outcome       text
);
CREATE INDEX IF NOT EXISTS idx_tournament_changes_t ON tournament_changes (tournament_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tournament_changes_open ON tournament_changes (match_id, kind) WHERE closed_at IS NULL;

ALTER TABLE tournament_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tournament_changes FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON tournament_changes FROM %I', r);
    END IF;
  END LOOP;
END $$;
COMMENT ON TABLE tournament_changes IS 'P2C-6/7/8: a tournament''s change history (corrections, questions, moves, adjustments, replacements, handovers).';
