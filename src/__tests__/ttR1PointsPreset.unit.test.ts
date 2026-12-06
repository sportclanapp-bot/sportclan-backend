/**
 * Table tennis audit round 1, R1-2: nothing pinned table tennis's table points — the same wrong
 * value in both repos' copies would have passed every test. ITTF Regulations 3.7.5.1 (a group):
 * a match won 2 points, a match lost 1, a match not played or not completed 0. Table tennis has no
 * drawn match; 1.5 (halfway) is carried for one an organiser records.
 */
import { pointsPresetFor, storedPoints } from '../utils/tournamentSettings';

// 4b-TT-1 (6 Dec 2026): and 0 for a match not completed (retired / defaulted) — the pin now holds the whole of 3.7.5.1.
test('table tennis opens on ITTF: 2 a win, 1 a loss, 0 a walkover lost, 0 a retired / defaulted loss', () => {
  expect(storedPoints(pointsPresetFor('tabletennis'))).toEqual({
    win: 2, draw: 1.5, loss: 1, noResult: null, walkoverWin: null, walkoverLoss: 0, sets: null, unfinishedLoss: 0,
  });
  expect(storedPoints(pointsPresetFor('table_tennis'))).toEqual(storedPoints(pointsPresetFor('tabletennis')));
});
