/**
 * Table tennis audit round 1, R1-2: nothing pinned table tennis's table points — the same wrong
 * value in both repos' copies would have passed every test. ITTF Regulations 3.7.5.1 (a group):
 * a match won 2 points, a match lost 1, a match not played or not completed 0. Table tennis has no
 * drawn match; 1.5 (halfway) is carried for one an organiser records.
 */
import { pointsPresetFor, storedPoints } from '../utils/tournamentSettings';

test('table tennis opens on ITTF: 2 a win, 1 a loss, 0 a walkover lost', () => {
  expect(storedPoints(pointsPresetFor('tabletennis'))).toEqual({
    win: 2, draw: 1.5, loss: 1, noResult: null, walkoverWin: null, walkoverLoss: 0, sets: null,
  });
  expect(storedPoints(pointsPresetFor('table_tennis'))).toEqual(storedPoints(pointsPresetFor('tabletennis')));
});
