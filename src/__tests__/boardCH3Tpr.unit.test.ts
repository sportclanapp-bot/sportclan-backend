/**
 * CH-3 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · the tournament performance rating (TPR) as an optional chess
 * tie-break step and a table column — only a tournament that picks it changes order.
 *
 * The expected values below are worked by hand from FIDE's rules, not from the code:
 *   FIDE Rating Regulations (2024) table 8.1(a): dp from the fractional score p (rounded to 2 decimals) —
 *     p 1.00 → +800, 0.83 → +273, 0.75 → +193, 0.67 → +125, 0.50 → 0, 0.33 → −125, 0.25 → −193, 0.00 → −800,
 *     and the table is symmetric about 0.50 (p and 1 − p give ±dp).
 *   FIDE Tie-Break Regulations C.07 (2024): TPR = ARO + dp; ARO = the average rating of the opponents met over the
 *     board, rounded to the nearest whole number (0.5 up); unplayed games (byes, forfeits) are left out.
 *   SportClan: a game against an unrated opponent is left out of both (as the app's ARO already leaves them out of
 *   the average); no rated game played → 0 (last on this step).
 */
import { dpFor, tournamentPerformance, FIDE_DP } from '../utils/tpr';
import { rankTeamsDetailed } from '../utils/standings';
import { tiebreaksFor, tiebreakLabel, tiebreakRefusal, tiebreakToken } from '../utils/tournamentSettings';
import { usesRatings } from '../utils/rankExtras';

const CHESS = { win: 1, draw: 0.5, loss: 0 } as never;

describe('CH-3 · FIDE’s dp table', () => {
  test('the table’s own rows (8.1a), read independently', () => {
    expect([1, 0.99, 0.9, 0.83, 0.75, 0.67, 0.6, 0.55, 0.51, 0.5].map(dpFor)).toEqual([800, 677, 366, 273, 193, 125, 72, 36, 7, 0]);
  });
  test('symmetric below 0.50', () => {
    expect([0, 0.01, 0.17, 0.25, 0.33, 0.49].map(dpFor)).toEqual([-800, -677, -273, -193, -125, -7]);
  });
  test('p is rounded to 2 decimals first (2.5 / 3 = 0.8333 → 0.83; 2 / 3 = 0.6667 → 0.67; 0.665 → 0.67)', () => {
    expect(dpFor(2.5 / 3)).toBe(273);
    expect(dpFor(2 / 3)).toBe(125);
    expect(dpFor(0.665)).toBe(125);
    expect(FIDE_DP.length).toBe(51); // 0.50 … 1.00
  });
});

describe('CH-3 · TPR = ARO + dp', () => {
  test('hand-worked players', () => {
    // 2 / 3 against 2000, 1800, 1600: ARO 1800, p 0.67 → +125 = 1925
    expect(tournamentPerformance([{ rating: 2000, score: 1 }, { rating: 1800, score: 1 }, { rating: 1600, score: 0 }])).toBe(1925);
    // ½ + ½ against 2100 and 1900: ARO 2000, p 0.50 → 2000
    expect(tournamentPerformance([{ rating: 2100, score: 0.5 }, { rating: 1900, score: 0.5 }])).toBe(2000);
    // 3 / 3 against three 1500s: 1500 + 800 = 2300; 0 / 2 against 1600 and 1700: ARO 1650 − 800 = 850
    expect(tournamentPerformance([1500, 1500, 1500].map((rating) => ({ rating, score: 1 })))).toBe(2300);
    expect(tournamentPerformance([{ rating: 1600, score: 0 }, { rating: 1700, score: 0 }])).toBe(850);
    // ARO 1500.5 rounds to 1501; 1 / 2 → 1501
    expect(tournamentPerformance([{ rating: 1500, score: 1 }, { rating: 1501, score: 0 }])).toBe(1501);
    // 1 / 4 against 1800 ×4: 1800 − 193 = 1607
    expect(tournamentPerformance([1, 0, 0, 0].map((score) => ({ rating: 1800, score })))).toBe(1607);
    expect(tournamentPerformance([])).toBe(0);
  });
});

describe('CH-3 · the tie-break step', () => {
  // A beat C, B beat D; A–B drew; C–D drew. A and B both 1.5. Ratings: C 2000, D 1400, B 1800, A 1600.
  // A: vs C (2000) 1, vs B (1800) ½ → ARO 1900, p 0.75 → 2093.  B: vs D (1400) 1, vs A (1600) ½ → ARO 1500, p 0.75 → 1693.
  const g = (a: string, b: string, w: string | null, round: number) => ({ team_a_id: a, team_b_id: b, winner_team_id: w, status: 'completed', round });
  const games = [g('A', 'C', 'A', 1), g('B', 'D', 'B', 1), g('A', 'B', null, 2), g('C', 'D', null, 2)];
  const ratings = new Map([['A', 1600], ['B', 1800], ['C', 2000], ['D', 1400]]);
  test('picked: it orders the level players (A above B) and shows as a column', () => {
    const d = rankTeamsDetailed(['B', 'A', 'C', 'D'], games as never, ['tpr'], CHESS, { ratings });
    expect(d.order.slice(0, 2)).toEqual(['A', 'B']);
    expect(d.tiebreaks.get('A')).toEqual([{ key: 'tpr', value: 2093 }]);
    expect(d.tiebreaks.get('B')).toEqual([{ key: 'tpr', value: 1693 }]);
  });
  test('only a tournament that picks it changes order (ARO alone puts B’s… no: the order without it is unchanged)', () => {
    const without = rankTeamsDetailed(['B', 'A', 'C', 'D'], games as never, ['buchholz'], CHESS, { ratings });
    expect(without.tiebreaks.get('A')!.some((x) => x.key === 'tpr')).toBe(false);
    // Buchholz: A met C (0.5) + B (1.5) = 2; B met D (0.5) + A (1.5) = 2 — level; then team id: A, B (TPR not read)
    expect(without.order.slice(0, 2)).toEqual(['A', 'B']);
    const flipped = new Map([['A', 1600], ['B', 1800], ['C', 1400], ['D', 2000]]);
    expect(rankTeamsDetailed(['B', 'A', 'C', 'D'], games as never, ['tpr'], CHESS, { ratings: flipped }).order.slice(0, 2)).toEqual(['B', 'A']);
    expect(rankTeamsDetailed(['B', 'A', 'C', 'D'], games as never, ['buchholz'], CHESS, { ratings: flipped }).order.slice(0, 2)).toEqual(['A', 'B']);
  });
  test('a bye and a forfeit are left out; an unrated opponent too', () => {
    const ms = [g('A', 'C', 'A', 1), { team_a_id: 'A', team_b_id: null, winner_team_id: 'A', status: 'completed', round: 2, score_summary: { bye: true } }, { ...g('A', 'D', 'A', 3), score_summary: { walkover: true } }, g('A', 'B', null, 4), g('A', 'E', 'A', 5)];
    const r = new Map([['C', 2000], ['B', 1800], ['D', 1000]]); // D rated but forfeited; E unrated
    // played and rated: vs C 1, vs B ½ → ARO 1900, p 0.75 → 2093
    expect(rankTeamsDetailed(['A', 'B', 'C', 'D', 'E'], ms as never, ['tpr'], CHESS, { ratings: r }).tiebreaks.get('A')).toEqual([{ key: 'tpr', value: 2093 }]);
  });
  test('a chess tie-break: listed, labelled, accepted for chess only; it reads ratings', () => {
    expect(tiebreaksFor('chess')).toContain('tpr');
    expect(tiebreaksFor('carrom')).not.toContain('tpr');
    expect(tiebreakToken('performance_rating')).toBe('tpr');
    expect(tiebreakLabel('chess', 'tpr')).toBe('Performance rating (TPR)');
    expect(tiebreakRefusal('chess', ['tpr', 'buchholz'])).toBeNull();
    expect(tiebreakRefusal('carrom', ['tpr'])).not.toBeNull();
    expect(usesRatings(['tpr'])).toBe(true);
  });
});
