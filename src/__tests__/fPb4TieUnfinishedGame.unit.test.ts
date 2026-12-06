/**
 * F-PB-4 (pickleball Phase 2 server kit, 5 Dec 2026): a pickleball rubber that ends inside a game — a player retires (the
 * 'retire' note) — keeps that game's points in its units, as a match does (the points were played; the table's point
 * difference and a "most points" tie count them). Inside a tie they were dropped (same shape as tennis F-TN-1).
 * AD-58 (pickleball audit R1-1, 6 Dec 2026): the retired rubber's games are now recorded by USA Pickleball 2026 Rule
 * 23.A.4 — the game in play is the retiring side's score v a winning score, games not played 11–0 — and its units are
 * those recorded games (the expected values below moved from the as-played points to the recorded ones).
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

test('retired inside game 1 of the only rubber so far: its units are the recorded games 2–11, 0–11 (2–22), not 0–0', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(2, 3), retire('A')], side);
  expect(rows(t)).toEqual([['S1', 'B', 2, 22]]);
});

test('retired inside game 2: the completed game and the recorded ones count (11–3, 5–11, 0–11 → 16–25)', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 3), ...pts(5, 7), retire('A')], side);
  expect(rows(t)).toEqual([['S1', 'B', 16, 25]]);
});

test('a rubber won in full has no game in play: 11–3, 11–5 → 22–8, and the next rubber starts at 0 (B retires at 4–1: 11–1, 11–0)', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 3), ...pts(11, 5), ...pts(4, 1), retire('B')], side);
  expect(rows(t)).toEqual([['S1', 'A', 22, 8], ['S2', 'A', 22, 1]]);
});

test('the tie’s point total (the table’s point difference) adds the retired rubber’s recorded games (3–11, 0–11)', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 0), ...pts(11, 0), ...pts(3, 2), retire('A')], side);
  expect([t.tie.unitsA, t.tie.unitsB]).toEqual([25, 22]);
});

test('games won count the recorded games (a "most games" count: A 1, B 2)', () => {
  const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 3), ...pts(5, 7), retire('A')], side);
  expect([t.scoreA, t.scoreB]).toEqual([1, 2]); // games: A won game 1 (11–3); B the recorded 5–11 and 0–11
  expect([t.tie.unitsA, t.tie.unitsB]).toEqual([16, 25]);
});
