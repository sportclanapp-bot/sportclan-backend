-- 181 · P2C-17 (Dipak, 1 Dec 2026: A): "I've paid" — a captain says their entry fee is paid (by UPI to the
-- organiser's UPI ID, outside SportClan), with an optional reference; the organiser confirms it (fee_paid_at, as
-- before) or says it wasn't received (the claim is cleared). No money passes through SportClan.
-- Additive, nothing existing changes. Safe to run twice. Until this runs the server answers "not available yet".
ALTER TABLE tournament_entries ADD COLUMN IF NOT EXISTS fee_claimed_at timestamptz;
ALTER TABLE tournament_entries ADD COLUMN IF NOT EXISTS fee_claim_ref text;
COMMENT ON COLUMN tournament_entries.fee_claimed_at IS 'P2C-17: when the captain said the entry fee is paid (cleared if the organiser says not received).';
COMMENT ON COLUMN tournament_entries.fee_claim_ref IS 'P2C-17: the payment reference the captain gave (UPI ref / UTR), up to 40 characters.';
