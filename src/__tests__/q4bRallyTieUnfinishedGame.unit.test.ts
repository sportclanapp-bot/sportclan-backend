/**
 * QUEUE 4b (AD-56, Dipak 6 Dec 2026): F-PB-4 in badminton and table tennis. A rubber of a team tie that ends inside
 * a game — a player retires (the 'retire' note) — keeps that game's points in its units, as a match does (the points
 * were played; the table's point difference and a "most points" tie count them). Before, only pickleball did.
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
const TIE: TieSpec = { rubbers: [S('S1', 'Singles 1'), S('S2', 'Singles 2'), S('S3', 'Singles 3')], win: 'games' };
const rows = (t: any) => t.results.map((r: any) => [r.key, r.winner, r.unitsA, r.unitsB]);

describe.each([
  ['badminton', { ...standardRules('badminton'), target: 21, cap: 30, bestOf: 3, tie: TIE }, 21],
  ['tabletennis', { ...standardRules('tabletennis'), target: 11, bestOf: 5, tie: TIE }, 11],
] as const)('%s', (slug, rules, T) => {
  test('retired inside game 1 of the only rubber so far: its units are that game’s points (2–3), not 0–0', () => {
    const t = rollupTieSpec(slug, rules as any, TIE, [...pts(2, 3), retire('A')], side);
    expect(rows(t)).toEqual([['S1', 'B', 2, 3]]);
  });

  test('retired inside game 2: the completed game and the unfinished one both count', () => {
    const t = rollupTieSpec(slug, rules as any, TIE, [...pts(T, 3), ...pts(5, 7), retire('A')], side);
    expect(rows(t)).toEqual([['S1', 'B', T + 5, 10]]);
  });

  test('a rubber won in full has no game in play, and the next rubber starts at 0', () => {
    const won = slug === 'tabletennis' ? [...pts(T, 3), ...pts(T, 5), ...pts(T, 1)] : [...pts(T, 3), ...pts(T, 5)];
    const t = rollupTieSpec(slug, rules as any, TIE, [...won, ...pts(4, 1), retire('B')], side);
    const want = slug === 'tabletennis' ? [3 * T, 9] : [2 * T, 8];
    expect(rows(t)).toEqual([['S1', 'A', want[0], want[1]], ['S2', 'A', 4, 1]]);
  });

  test('the tie’s point total (the table’s point difference) adds the unfinished game’s points', () => {
    const won = slug === 'tabletennis' ? [...pts(T, 0), ...pts(T, 0), ...pts(T, 0)] : [...pts(T, 0), ...pts(T, 0)];
    const t = rollupTieSpec(slug, rules as any, TIE, [...won, ...pts(3, 2), retire('A')], side);
    const full = slug === 'tabletennis' ? 3 * T : 2 * T;
    expect([t.tie.unitsA, t.tie.unitsB]).toEqual([full + 3, 2]);
  });

  test('games won do not take the unfinished game’s points (a "most games" count stays whole games)', () => {
    const t = rollupTieSpec(slug, rules as any, TIE, [...pts(T, 3), ...pts(5, 7), retire('A')], side);
    expect([t.scoreA, t.scoreB]).toEqual([1, 0]);
    expect([t.tie.unitsA, t.tie.unitsB]).toEqual([T + 5, 10]);
  });
});
