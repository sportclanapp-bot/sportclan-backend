/**
 * PB-5 A (pickleball session, 5 Dec 2026) · USA Pickleball 2026 Rule 21.A: two standard time-outs a side a
 * game (three in a game to 21), one minute each. The server's copy of the core counts them per game (the
 * controller refuses one past the allowance — run by the pickleball server kit); the timeline and the edit
 * log say "Time-out" (USA Pickleball's word).
 */
import { pbTimeoutsPerGame, PB_TIMEOUT_SECONDS, sideOutReplay } from '../utils/pickleballCore';
import { sportCommentary } from '../utils/commentary';
import { describeEvent } from '../utils/editLog';

const ctx = (sport: string) => ({ sport, teamA: 'Dinkers', teamB: 'Lobbers', period: 1 }) as never;
const to = (side: 'A' | 'B') => ({ event_type: 'timeout', payload: { team_side: side } });
const rally = (side: 'A' | 'B') => ({ event_type: 'score', payload: { team_side: side, kind: 'rally' } });
const opts = { target: 11, winBy2: true, maxGames: 3, doubles: true };

test('the allowance: 2 a game to 11 or 15, 3 a game to 21; one minute', () => {
  expect([pbTimeoutsPerGame(11), pbTimeoutsPerGame(15), pbTimeoutsPerGame(21), pbTimeoutsPerGame(7)]).toEqual([2, 2, 3, 2]);
  expect(PB_TIMEOUT_SECONDS).toBe(60);
});
test('side-out: counted per side per game, a third ignored, a new game starts again; no score', () => {
  const s = sideOutReplay([to('A'), to('A'), to('A'), to('B')], opts);
  expect([s.to, s.cur]).toEqual([{ A: 2, B: 1 }, { A: 0, B: 0 }]);
  const g1 = [to('A'), to('A'), ...Array.from({ length: 11 }, () => rally('A'))];
  expect(sideOutReplay(g1, opts).to).toBeUndefined(); // game 2: none taken yet
  expect(sideOutReplay([...g1, to('A')], opts).to).toEqual({ A: 1, B: 0 });
  expect(sideOutReplay([to('B'), to('B'), to('B')], { ...opts, target: 21 }).to).toEqual({ A: 0, B: 3 });
});
test('the timeline and the edit log say Time-out', () => {
  expect(sportCommentary('timeout', { team_side: 'B' }, ctx('pickleball'))).toBe('⏸ Time-out — Lobbers');
  expect(describeEvent('timeout', { team_side: 'B' }, ctx('pickleball'))).toBe('Lobbers time-out');
  expect(sportCommentary('timeout', { team_side: 'B' }, ctx('volleyball'))).toBe('⏸ Timeout — Lobbers');
});
