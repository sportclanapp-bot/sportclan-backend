/**
 * E64 gaps G-05 (Dipak approved, 30 Nov 2026): a batter run out while running byes or leg-byes. The bye /
 * leg-bye is the delivery (a ball of the over; its runs are extras — not the batter's, not the bowler's), then
 * the run-out, which is no further ball and nobody's wicket for the bowler. Only a run-out can be off byes.
 */
import { aggregateCricketPlayers } from '../controllers/scoring.controller';
import { wicketShapeProblem, offBallsFor, sideTotals, WICKET_OFF } from '../utils/cricketRules';
import { timelineLine } from '../utils/commentary';

const S = 'bat-s', N = 'bat-n', BW = 'bowl-1';
const base = { team_side: 'A', batsman_id: S, batsman_name: 'Sam', non_striker_id: N, non_striker_name: 'Nat', bowler_id: BW, bowler_name: 'Bo' };
const ev = (event_type: string, p: Record<string, unknown>) => ({ event_type, payload: { ...base, ...p } });

test('the rule: a run-out (and since D-28 obstructing the field) can be off byes or leg-byes', () => {
  expect(WICKET_OFF.bye).toEqual(['runout', 'obstructingthefield']); // D-28 (Dipak, 30 Nov 2026)
  expect(WICKET_OFF.leg_bye).toEqual(['runout', 'obstructingthefield']);
  expect(wicketShapeProblem({ wicket_type: 'run_out', off: 'bye', is_extra: true })).toBeNull();
  expect(wicketShapeProblem({ wicket_type: 'run_out', off: 'leg_bye', is_extra: true })).toBeNull();
  expect(wicketShapeProblem({ wicket_type: 'stumped', off: 'bye', is_extra: true })).toBe('Off byes or leg-byes a batter can only be run out or out obstructing the field.'); // D-28
  expect(wicketShapeProblem({ wicket_type: 'run_out', off: 'bye' })).toBe('A wicket off a wide, a no-ball, byes or leg-byes is no ball of the over.');
  expect(wicketShapeProblem({ wicket_type: 'run_out', off: 'four', is_extra: true })).toBe('A wicket can be off a wide, a no-ball, byes or leg-byes — nothing else.');
  expect(offBallsFor('run_out')).toEqual(['wide', 'no_ball', 'bye', 'leg_bye']);
  expect(offBallsFor('stumped')).toEqual(['wide']);
});

test.each([['B', 'bye'], ['Lb', 'leg_bye']])('%s: 2 run, then the non-striker run out: 2 extras, 1 ball, 1 wicket, nobody’s wicket', (type, off) => {
  const evs = [ev('extra', { type, runs: 2, is_extra: true }), ev('wicket', { wicket_type: 'run_out', off, is_extra: true, out_batsman_id: N, out_batsman_name: 'Nat' })];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 2, balls: 1, wickets: 1 });
  const p = aggregateCricketPlayers(evs);
  expect([p[S]!.balls, p[S]!.runs, p[S]!.out]).toEqual([1, 0, false]); // faced the ball, the runs are extras
  expect([p[N]!.out, p[N]!.dismissal]).toEqual([true, 'run_out']);
  expect([p[BW]!.bowl_balls, p[BW]!.bowl_runs, p[BW]!.bowl_wickets]).toEqual([1, 0, 0]); // byes aren't the bowler's; a run-out isn't his wicket
});

test('the timeline says it', () => {
  const line = timelineLine('wicket', { ...base, wicket_type: 'run_out', off: 'leg_bye', is_extra: true }, { sport: 'cricket' } as never).text;
  expect(line).toMatch(/· while running leg-byes/);
  expect(timelineLine('wicket', { ...base, wicket_type: 'run_out', off: 'bye', is_extra: true }, { sport: 'cricket' } as never).text).toMatch(/· while running byes/);
});
