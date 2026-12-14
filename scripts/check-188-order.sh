#!/bin/bash
# Audit N1 check (local only, never a live database): a throw-away Postgres 16 cluster (a temp dir, port 55440,
# schema stubs only), removed after. Needs initdb / pg_ctl / psql on PATH. Exit 0 = PASS.
# 1) 188 alone (no 186), psql WITHOUT stop-on-error: it must refuse with "run 186 ... first" and change NOTHING.
# 2) 186 -> 188 -> 188 again: clean (no ERROR), tables/columns/checks as expected (2d: SEC-W-3d's tie_fit_asks).
set -u
D=${PGWORK:-$(mktemp -d)}; MIG=${MIG:-$(cd "$(dirname "$0")/../supabase/migrations" && pwd)}
PORT=55440; export PGHOST=$D PGPORT=$PORT PGUSER=postgres
[ -e ~/SportClan/.mem-hold ] && { echo MEM-HOLD; exit 2; }
rm -rf "$D/data"; initdb -D "$D/data" -U postgres -A trust >/dev/null 2>&1 || { echo initdb failed; exit 3; }
pg_ctl -D "$D/data" -o "-p $PORT -k $D -c listen_addresses='' -c shared_buffers=16MB" -l "$D/log.txt" -w start >/dev/null || { echo start failed; exit 3; }
trap 'pg_ctl -D "$D/data" -m fast stop >/dev/null 2>&1; rm -rf "$D/data" "$D/stub.sql"' EXIT
fail=0
STUB="$D/stub.sql"; cat > "$STUB" <<'SQL'
CREATE TABLE public.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.teams (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.matches (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.team_join_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, user_id uuid, status text);
SQL
q() { psql -X -q -t -A -d "$1" -c "$2"; }
for db in a b; do psql -X -q -d postgres -c "CREATE DATABASE $db" ; psql -X -q -d $db -f "$STUB"; done
# 1
out=$(psql -X -d a -f "$MIG/188_phase5_security_fixes.sql" 2>&1)
echo "$out" | grep -q "run 186_parental_consent.sql first" && echo "1a refusal names 186: ok" || { echo "1a FAIL: no 'run 186 first' refusal"; fail=1; }
ti=$(q a "SELECT to_regclass('public.tournament_invites') IS NOT NULL"); pb=$(q a "SELECT count(*) FROM information_schema.columns WHERE table_name='team_join_requests' AND column_name='proposed_by'")
[ "$ti" = f ] && [ "$pb" = 0 ] && echo "1b nothing half-applied: ok" || { echo "1b FAIL: half-applied (tournament_invites=$ti, proposed_by cols=$pb)"; fail=1; }
# 2
o2=$(psql -X -d b -f "$MIG/186_parental_consent.sql" 2>&1; psql -X -d b -f "$MIG/188_phase5_security_fixes.sql" 2>&1; psql -X -d b -f "$MIG/188_phase5_security_fixes.sql" 2>&1)
echo "$o2" | grep -q ERROR && { echo "2 FAIL: errors on 186 -> 188 -> 188:"; echo "$o2" | grep ERROR | head; fail=1; } || echo "2a 186 -> 188 -> 188 clean: ok"
chk=$(q b "SELECT (to_regclass('public.tournament_invites') IS NOT NULL)::text || ',' || (SELECT count(*) FROM information_schema.columns WHERE table_name='parental_consents' AND column_name='declined_at') || ',' || (SELECT relrowsecurity FROM pg_class WHERE oid='public.tournament_invites'::regclass)::text")
[ "$chk" = "true,1,true" ] && echo "2b schema as expected: ok" || { echo "2b FAIL: $chk"; fail=1; }
# SEC-W-3b: an 'eligibility' invitation is a kind the table takes
ok=$(psql -X -q -t -A -d b -c "WITH u AS (INSERT INTO public.users DEFAULT VALUES RETURNING id), t AS (INSERT INTO public.tournaments DEFAULT VALUES RETURNING id) INSERT INTO public.tournament_invites (kind, tournament_id, user_id, status) SELECT 'eligibility', t.id, u.id, 'accepted' FROM u, t RETURNING kind" 2>&1)
[ "$ok" = eligibility ] && echo "2c eligibility kind accepted: ok" || { echo "2c FAIL: $ok"; fail=1; }
# SEC-W-3d: tie_fit_asks — made, RLS on, one waiting ask per (match, side, player)
t3=$(q b "SELECT (SELECT relrowsecurity FROM pg_class WHERE oid='public.tie_fit_asks'::regclass)::text")
dup=$(psql -X -q -t -A -d b -c "WITH u AS (INSERT INTO public.users DEFAULT VALUES RETURNING id), m AS (INSERT INTO public.matches DEFAULT VALUES RETURNING id) INSERT INTO public.tie_fit_asks (match_id, side, user_id, request) SELECT m.id, 'A', u.id, '{}'::jsonb FROM u, m UNION ALL SELECT m.id, 'A', u.id, '{}'::jsonb FROM u, m" 2>&1)
[ "$t3" = true ] && echo "$dup" | grep -q tie_fit_asks_one_pending && echo "2d tie_fit_asks (RLS, one waiting ask): ok" || { echo "2d FAIL: rls=$t3 dup=$dup"; fail=1; }
[ $fail = 0 ] && echo PASS || echo FAIL
exit $fail
