/**
 * Tennis audit R1-4 lesson (pickleball session, 5 Dec 2026): pin pickleball's table points on the Host form in
 * BOTH repos, so one wrong value in both copies can't pass. USA Pickleball 2026 Rule 15.B.4: a round robin
 * ranks on matches won — a win 1, a loss 0 (a timed match left level, WPBL: 1/2).
 */
import { pointsPresetFor, storedPoints } from '../utils/tournamentSettings';

test('pickleball opens on 1 a win, 1/2 a draw, 0 a loss', () => {
  expect(storedPoints(pointsPresetFor('pickleball'))).toEqual({
    win: 1, draw: 0.5, loss: 0, noResult: null, walkoverWin: null, walkoverLoss: null, sets: null,
  });
});
