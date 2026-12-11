/**
 * CR-2 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · the junior / sub-junior carrom preset and "queen at any stage".
 * Rules re-read 11 Dec 2026 (the national carrom body's "new version rules" page): seniors play a set of at most
 * 8 boards or 25 points, whichever is earlier; ALL OTHER age groups (junior, sub-junior …) at most 6 boards or 21 points,
 * whichever is earlier, a 25-minute limit for each set, and "the value of the Queen will be credited at all stages of
 * the set irrespective of the score". Level after the 6 boards: a tie-breaker (the core's extra board until one side
 * leads — BUILD 3.74).
 * AS-10 B: the preset is NOT labelled with any governing body's name — "Junior & sub-junior".
 * "Queen at any stage" is the existing per-match setting queenCutoff: false (BUILD 3.73); the preset turns it on.
 */
import { CARROM_PRESETS, CARROM_JUNIOR, rulesRefusal, rulesOf, standardRules, carromOptsOf, timedRulesLabel } from '../utils/matchRules';
import { carromReplay, carromTimeUp, emptyCarrom, carromBoard } from '../utils/carromCore';

const junior = { ...standardRules('carrom'), ...CARROM_JUNIOR };

test('the preset: 21 points or 6 boards, 25 minutes a set, the queen counts at any stage', () => {
  expect(CARROM_JUNIOR).toEqual({ target: 21, boardCap: 6, gameMinutes: 25, queenPoints: 3, queenCutoff: false });
  expect(CARROM_PRESETS.map((p) => p.name)).toEqual(['Official', 'Home', 'Junior & sub-junior']);
  expect(CARROM_PRESETS[2]).toMatchObject({ target: 21, queenPoints: 3, boardCap: 6, gameMinutes: 25, queenCutoff: false });
});

test('AS-10 B: no governing body named in any preset name or the rules line', () => {
  const words = [...CARROM_PRESETS.map((p) => p.name), timedRulesLabel('carrom', junior as never) ?? ''].join(' ');
  expect(words).not.toMatch(/AICF|ICF|All India|Federation|Association/i);
  expect(timedRulesLabel('carrom', junior as never)).toBe('games to 21 · queen always counts · 6 boards a game · 25 min a game');
});

test('a match may carry it (the rules check accepts it; stored and read back as is)', () => {
  expect(rulesRefusal('carrom', junior)).toBeNull();
  expect(carromOptsOf(rulesOf('carrom', { rules: junior }))).toEqual({ gamesToWin: 2, target: 21, queenPoints: 3, queenCutoff: false, boardCap: 6, gameMinutes: 25 });
});

describe('the core plays it', () => {
  const o = carromOptsOf(rulesOf('carrom', { rules: { ...junior, bestOf: 1 } }));
  test('the queen counts at any stage: at 19 a board of 2 pieces + the queen takes the game (19 + 5 = 24 ≥ 21)', () => {
    let s = carromReplay([{ winner: 'A', piecesLeft: 9, queen: false }, { winner: 'A', piecesLeft: 9, queen: false }, { winner: 'A', piecesLeft: 1, queen: false }], o); // 19
    expect(s.points.A).toBe(19);
    s = carromBoard(s, { winner: 'A', piecesLeft: 2, queen: true }, o);
    expect(s.games).toEqual([{ A: 24, B: 0 }]);
    // the senior game (cut-off at 22) would not have counted the queen at 22: here at 20 it does, under the official one it too would; at 22+ only here
    expect(carromBoard({ ...emptyCarrom(), points: { A: 18, B: 0 } }, { winner: 'A', piecesLeft: 0, queen: true }, o).winner).toBe('A'); // 18 + 3 = 21
  });
  test('6 boards: the side ahead takes the set; level after 6, the next board that puts a side ahead does', () => {
    const b = (w: 'A' | 'B', n: number) => ({ winner: w, piecesLeft: n, queen: false });
    expect(carromReplay([b('A', 2), b('B', 1), b('A', 1), b('B', 1), b('A', 1), b('B', 1)], o).winner).toBe('A'); // 4–3 after 6
    const level = carromReplay([b('A', 2), b('B', 2), b('A', 1), b('B', 1), b('A', 1), b('B', 1)], o);
    expect([level.winner, level.points]).toEqual([null, { A: 4, B: 4 }]);
    expect(carromBoard(level, b('B', 1), o).winner).toBe('B');
  });
  test('25 minutes: time called, the side ahead takes the set', () => {
    const s = carromReplay([{ winner: 'B', piecesLeft: 3, queen: true }], o);
    expect(carromTimeUp(s, o).winner).toBe('B');
  });
});
