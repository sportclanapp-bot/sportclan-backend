/**
 * F-PB-2 (pickleball session, 5 Dec 2026) — the server's copy of pickleballCore (byte-identical to the
 * app's): USA Pickleball 2026 Rule 21.F.2 "must change ... initial service for the next game". A SWAP
 * SERVER before a game's first rally says who served first in it; the next game opens with the other side.
 * The server replays side-out matches (only the server scores), so who serves first decides the score.
 */
import { sideOutReplay } from '../utils/pickleballCore';

const opts = { target: 11, winBy2: true, maxGames: 3, doubles: false };
const rally = (side: 'A' | 'B') => ({ event_type: 'score', payload: { team_side: side, kind: 'rally' } });
const swap = { event_type: 'serve_swap', payload: { kind: 'serve_swap' } };

test('a swap at game 1 carries: A serves first in game 2, so A’s rally scores', () => {
  const g1 = [swap, ...Array.from({ length: 11 }, () => rally('B'))];
  const s = sideOutReplay([...g1, rally('A')], opts);
  expect(s.cur).toEqual({ A: 1, B: 0 }); // before F-PB-2: B served first again, A's rally was a side out (0-0)
});
test('no swap: B opens game 2 (as before)', () => {
  const s = sideOutReplay([...Array.from({ length: 11 }, () => rally('A')), rally('B')], opts);
  expect(s.cur).toEqual({ A: 0, B: 1 });
});
test('a swap mid-game is a correction: the game’s first server stands', () => {
  const s = sideOutReplay([rally('A'), swap, ...Array.from({ length: 11 }, () => rally('B')), rally('B')], opts);
  expect(s.cur).toEqual({ A: 0, B: 1 }); // A served game 1 first → B opens game 2
});
