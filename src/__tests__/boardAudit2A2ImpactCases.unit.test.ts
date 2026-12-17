/**
 * Board audit round 2 · the closing audit's own A2 cases, kept (K1 is T1: the knockout in the key; R1 the read fails closed).
 *  K1 — a knockout drawn while the correction is open, neither player in it: asked again (the key holds the knockout).
 *  K2 — only a later game's state changed: not asked again (AD-BA1).
 *  K3 — a correction opened before the key was kept (legacy): compared by its lines.
 *  R1 — the save-time impact read: the tournaments read FAILS → does the gate fail closed (throw) or read "nothing later"?
 */
import { fakeDb } from './helpers/fakeSupabase';
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'chess') }));
// eslint-disable-next-line import/first
import { correctionImpact, correctionImpactOf, impactKey, impactSeen } from '../utils/swissCorrectionImpact';

const T = 'T1';
const m = (id: string, round: number, a: string, b: string | null, status = 'completed', extra: Record<string, unknown> = {}) =>
  ({ id, tournament_id: T, round, match_no: 0, bracket: null, status, team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b, score_summary: b ? {} : { bye: true }, voided_at: null, ...extra });
const t = { format: 'swiss', settings: { v: 1, swiss: { rounds: 2, paired: 2, knockout: 2 } }, tiebreaker_rules: ['buchholz'], entry_kind: 'singles' };
const name = (id: string) => id;

test('K1: a knockout drawn while the correction is open (neither corrected player in it) is asked again', () => {
  const me = m('g1', 1, 'A', 'B');
  const ms = [me, m('g2', 1, 'C', 'D'), m('g3', 2, 'A', 'C'), m('g4', 2, 'B', 'D')];
  const before = correctionImpact(me, t, 'chess', ms, name)!;
  const now = correctionImpact(me, t, 'chess', [...ms, m('k1', 1, 'C', 'D', 'scheduled', { bracket: 'ko' })], name)!;
  expect(now.knockout).toBe(true);
  expect(impactSeen(now, { later: before.lines, later_key: impactKey(before) })).toBe(false);
});

test('K2: a later game merely finished since → not asked again', () => {
  const me = m('g1', 1, 'A', 'B');
  const ms = [me, m('g2', 1, 'C', 'D'), m('g3', 2, 'A', 'C', 'scheduled'), m('g4', 2, 'B', 'D', 'scheduled')];
  const before = correctionImpact(me, t, 'chess', ms, name)!;
  const now = correctionImpact(me, t, 'chess', ms.map((x) => (x.round === 2 ? { ...x, status: 'completed' } : x)), name)!;
  expect(impactSeen(now, { later: before.lines, later_key: impactKey(before) })).toBe(true);
});

test('K3: legacy correction (lines only, no key): the same lines → seen; a new round → asked', () => {
  const me = m('g1', 1, 'A', 'B');
  const ms = [me, m('g2', 1, 'C', 'D'), m('g3', 2, 'A', 'C', 'scheduled'), m('g4', 2, 'B', 'D', 'scheduled')];
  const t3 = { ...t, settings: { v: 1, swiss: { rounds: 3, paired: 3 } } };
  const before = correctionImpact(me, t3, 'chess', ms, name)!;
  expect(impactSeen(before, { later: before.lines })).toBe(true);
  const now = correctionImpact(me, t3, 'chess', [...ms, m('g5', 3, 'A', 'D', 'scheduled'), m('g6', 3, 'B', 'C', 'scheduled')], name)!;
  expect(impactSeen(now, { later: before.lines })).toBe(false);
});

test('R1: the save-time impact read — the tournaments read fails: fail closed (throw), never "nothing later is paired"', async () => {
  db = fakeDb({ tournaments: [{ id: T, ...t, sport_id: 's' }], matches: [m('g1', 1, 'A', 'B'), m('g2', 1, 'C', 'D'), m('g3', 2, 'A', 'C', 'scheduled'), m('g4', 2, 'B', 'D', 'scheduled')], tournament_entries: [] },
    { fail: (table, op) => (table === 'tournaments' && op === 'select' ? { message: 'read failed', code: '57014' } : null) });
  let out: unknown = 'threw';
  try { out = await correctionImpactOf(m('g1', 1, 'A', 'B') as never); } catch { out = 'threw'; }
  // eslint-disable-next-line no-console
  console.log('R1', out === 'threw' ? 'threw (fail closed)' : `returned ${JSON.stringify(out)} (the gate reads this as nothing later)`);
  expect(out).toBe('threw');
});

test('R1 control: the same read working → the impact (round 2 paired)', async () => {
  db = fakeDb({ tournaments: [{ id: T, ...t, sport_id: 's' }], matches: [m('g1', 1, 'A', 'B'), m('g2', 1, 'C', 'D'), m('g3', 2, 'A', 'C', 'scheduled'), m('g4', 2, 'B', 'D', 'scheduled')], tournament_entries: [] });
  const out = await correctionImpactOf(m('g1', 1, 'A', 'B') as never);
  expect(out?.later_rounds).toEqual([2]);
});
