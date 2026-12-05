/**
 * F-TN-7 (tennis phone kit TN-131, 5 Dec 2026): a tennis result's "Games" in the exports (fixtures / results sheets,
 * PDF / Excel / CSV) read "6–4, 6–7, 1–0": no tiebreak points, the match tiebreak as a 1–0 set, and a retirement's
 * unfinished set in points. Tennis writes "6–4, 6–7(5), [10–7]" and "6–3, 2–4 (ret.)" (the set's games). Other sports
 * unchanged.
 */
import { gamesText } from '../controllers/tournaments.controller';

describe('F-TN-7 · tennis games text', () => {
  it('a tiebreak set takes the loser’s points; a match tiebreak is written in brackets', () => {
    expect(gamesText({ A: { sets: [6, 6, 1], points: 0 }, B: { sets: [4, 7, 0], points: 0 }, set_tiebreaks: [null, { A: 5, B: 7 }, { A: 10, B: 7 }] } as never)).toBe('6–4, 6–7(5), [10–7]');
    expect(gamesText({ A: { sets: [7, 6], points: 0 }, B: { sets: [6, 3], points: 0 }, set_tiebreaks: [{ A: 8, B: 6 }, null] } as never)).toBe('7–6(6), 6–3');
  });
  it('a retirement keeps the unfinished set’s games, not its points', () => {
    expect(gamesText({ A: { sets: [3], games: 2, points: 1 }, B: { sets: [6], games: 4, points: 2 }, retired: { side: 'A' }, set_tiebreaks: [null] } as never)).toBe('3–6, 2–4 (ret.)');
  });
  it('a rally sport is as before', () => {
    expect(gamesText({ A: { sets: [21, 19], points: 0 }, B: { sets: [15, 21], points: 0 } })).toBe('21–15, 19–21');
    expect(gamesText({ A: { sets: [15], points: 12 }, B: { sets: [12], points: 9 }, retired: { side: 'B' } })).toBe('15–12, 12–9 (ret.)');
  });
});
