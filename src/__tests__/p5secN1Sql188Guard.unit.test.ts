/**
 * Audit N1 (13 Dec 2026): SQL 188 runs after 186, before the backend deploy. Run alone it failed at its first line
 * and, without stop-on-error, half-applied (tournament_invites and proposed_by made, every parental part refused). It is
 * now one transaction whose first step refuses ("run 186_parental_consent.sql first") when 186's tables are missing.
 * The behaviour itself was proved on a throw-away Postgres 16 (FIXES_LOG_3: 188 alone → refused, nothing changed;
 * 186 → 188 → 188 clean); this test keeps the file's shape.
 */
import fs from 'fs';
import path from 'path';

const sql = fs.readFileSync(path.join(__dirname, '../../supabase/migrations/188_phase5_security_fixes.sql'), 'utf8');
const statements = sql.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--'));

test('188 is one transaction: BEGIN is its first statement and COMMIT its last', () => {
  expect(statements[0]!.trim()).toBe('BEGIN;');
  expect(statements[statements.length - 1]!.trim()).toBe('COMMIT;');
  expect(sql.match(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/gim)).toHaveLength(2);
});

test('its first step refuses, naming 186, when 186’s tables are missing — before anything is changed', () => {
  const guard = sql.indexOf('RAISE EXCEPTION');
  expect(guard).toBeGreaterThan(sql.indexOf('BEGIN;'));
  const firstChange = sql.search(/^\s*(ALTER|CREATE)\s/im);
  expect(guard).toBeLessThan(firstChange);
  const block = sql.slice(sql.indexOf('DO $$'), guard + 200);
  expect(block).toMatch(/to_regclass\('public\.parental_consents'\) IS NULL/);
  expect(block).toMatch(/to_regclass\('public\.parental_consent_events'\) IS NULL/);
  expect(block).toMatch(/run 186_parental_consent\.sql first/);
});
