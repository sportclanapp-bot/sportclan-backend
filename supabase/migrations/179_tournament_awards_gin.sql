-- E64 decisions (L3 DC-3, 30 Nov 2026): a player's profile (GET /users/:id/honours → awards) finds the
-- organiser's awards that name them with `settings->'awards' @> '[{"user_id": …}]'` on completed
-- tournaments. Without an index that read scanned the settings of every completed tournament on every
-- profile open. A GIN index on just the awards list, completed tournaments only.
-- Adds an index only: no row is changed. The code works the same without it (only slower).
create index if not exists idx_tournaments_completed_awards
  on tournaments using gin ((settings -> 'awards') jsonb_path_ops)
  where status = 'completed';
