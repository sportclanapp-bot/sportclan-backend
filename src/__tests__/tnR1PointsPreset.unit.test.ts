/**
 * Tennis audit round 1, R1-4: nothing pinned tennis's table points on the Host form — the same wrong
 * value in both repos' copies would have passed every test. Tennis (like badminton / pickleball /
 * carrom) ranks a table on matches won: a win 1, a draw 1/2, a loss 0 (TN-002, TN-090).
 */
import { pointsPresetFor, storedPoints } from '../utils/tournamentSettings';

test('tennis opens on 1 a win, 1/2 a draw, 0 a loss', () => {
  expect(storedPoints(pointsPresetFor('tennis'))).toEqual({
    win: 1, draw: 0.5, loss: 0, noResult: null, walkoverWin: null, walkoverLoss: null, sets: null,
  });
});
