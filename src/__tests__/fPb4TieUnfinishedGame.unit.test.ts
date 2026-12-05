/**
 * F-PB-4 (pickleball Phase 2 server kit, 5 Dec 2026): a pickleball rubber that ends inside a game — a player retires (the
 * 'retire' note) — keeps that game's points in its units, as a match does (the points were played; the table's point
 * difference and a "most points" tie count them). Inside a tie they were dropped (same shape as tennis F-TN-1).
 */
import { rollupTieSpec } from '../controllers/scoring.controller';
import { type TieSpec } from '../utils/tieCore';
import { standardRules } from '../utils/matchRules';

const side = (p: any) => (p?.team_side === 'B' ? 'B' : 'A') as 'A' | 'B';
const pt = (s: 'A' | 'B') => ({ event_type: 'score', payload: { team_side: s, kind: 'point', value: 1 } });
/** a game's points, the loser's first (so the winner's last point ends it). */
const pts = (a: number, b: number) => (a >= b ? [...Array(b).fill(0).map(() => pt('B')), ...Array(a).fill(0).map(() => pt('A'))] : [...Array(a).fill(0).map(() => pt('A')), ...Array(b).fill(0).map(() => pt('B'))]);
const retire = (s: 'A' | 'B') => ({ event_type: 'note', payload: { kind: 'retire', team_side: s } });
const S = (key: string, label: string) => ({ key, label, players: 1 as const });
const TWO: TieSpec = { rubbers: [S('S1', 'Singles 1'), S('S2', 'Singles 2'), S('S3', 'Singles 3')], win: 'games' };
const rules = { ...standardRules('pickleball'), scoring: 'rally', target: 11, bestOf: 3, tie: TWO } as any;
const rows = (t: any) => t.results.map((r: any) => [r.key, r.winner, r.unitsA, r.unitsB]);

test('retired inside game 1 of the only rubber so far: its units are that game’s points (2–3), not 0–0', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(2, 3), retire('A')], side);
  expect(rows(t)).toEqual([['S1', 'B', 2, 3]]);
});

test('retired inside game 2: the completed game and the unfinished one both count (11–3 then 5–7 → 16–10)', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 3), ...pts(5, 7), retire('A')], side);
  expect(rows(t)).toEqual([['S1', 'B', 16, 10]]);
});

test('a rubber won in full has no game in play: 11–3, 11–5 → 22–8, and the next rubber starts at 0', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 3), ...pts(11, 5), ...pts(4, 1), retire('B')], side);
  expect(rows(t)).toEqual([['S1', 'A', 22, 8], ['S2', 'A', 4, 1]]);
});

test('the tie’s point total (the table’s point difference) adds the unfinished game’s points', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 0), ...pts(11, 0), ...pts(3, 2), retire('A')], side);
  expect([t.tie.unitsA, t.tie.unitsB]).toEqual([25, 2]);
});

test('games won do not take the unfinished game’s points (a "most games" count stays whole games)', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 3), ...pts(5, 7), retire('A')], side);
  expect([t.scoreA, t.scoreB]).toEqual([1, 0]); // games: A won game 1 (11–3); the unfinished 5–7 is no game won
  expect([t.tie.unitsA, t.tie.unitsB]).toEqual([16, 10]);
});
