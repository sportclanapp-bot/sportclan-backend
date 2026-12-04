/** TD-1 (Dipak, 4 Dec 2026) · TT-066: a table tennis time-out on the timeline in the ITTF word; volleyball keeps "Timeout". */
import { sportCommentary } from '../utils/commentary';

const ctx = (sport: string) => ({ sport, teamA: 'Loops', teamB: 'Chops', period: 1 }) as never;
test('table tennis says Time-out; volleyball Timeout', () => {
  expect(sportCommentary('timeout', { team_side: 'B' }, ctx('tabletennis'))).toBe('⏸ Time-out — Chops');
  expect(sportCommentary('timeout', { team_side: 'B' }, ctx('volleyball'))).toBe('⏸ Timeout — Chops');
});

// eslint-disable-next-line import/first
import { describeEvent } from '../utils/editLog';
test('the edit log (L3 review #8): table tennis "time-out", volleyball "timeout"', () => {
  expect(describeEvent('timeout', { team_side: 'B' }, ctx('tabletennis'))).toBe('Chops time-out');
  expect(describeEvent('timeout', { team_side: 'B' }, ctx('volleyball'))).toBe('Chops timeout');
});
