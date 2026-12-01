/**
 * E64 final · L3 FB-N2: the batter named as out at the other end was checked against the non-striker only when the
 * ball named one — a hand-built {obstructing, out_batsman_id: <a bowler>} with no batters named was taken, and a
 * run-out was never checked. Obstructing by the other batter (decision 39's apps send both batters) must name both;
 * a run-out is checked whenever the non-striker is named (older apps, F141 → N-R7-269, sent none: still taken).
 */
import { wicketShapeProblem } from '../utils/cricketRules';

const both = { batsman_id: 'S', non_striker_id: 'N' };

test('obstructing by the other batter names both batters', () => {
  expect(wicketShapeProblem({ wicket_type: 'obstructing_the_field', out_batsman_id: 'BO' })).toBe('Name both batters for obstructing the field by the batter at the other end.');
  expect(wicketShapeProblem({ wicket_type: 'obstructing_the_field', batsman_id: 'S', out_batsman_id: 'N' })).toBe('Name both batters for obstructing the field by the batter at the other end.');
  expect(wicketShapeProblem({ wicket_type: 'obstructing_the_field', ...both, out_batsman_id: 'N' })).toBeNull();
  expect(wicketShapeProblem({ wicket_type: 'obstructing_the_field', ...both, out_batsman_id: 'BO' })).toBe('The batter out obstructing the field is the striker or the non-striker.');
});
test('a run-out of the other batter is checked when the non-striker is named', () => {
  expect(wicketShapeProblem({ wicket_type: 'run_out', ...both, out_batsman_id: 'BO' })).toBe('The batter run out is the striker or the non-striker.');
  expect(wicketShapeProblem({ wicket_type: 'run_out', ...both, out_batsman_id: 'N' })).toBeNull();
});
test('older apps: a run-out with no non-striker named is still taken; no out_batsman_id is the striker, as before', () => {
  expect(wicketShapeProblem({ wicket_type: 'run_out', batsman_id: 'S', out_batsman_id: 'N' })).toBeNull();
  expect(wicketShapeProblem({ wicket_type: 'obstructing_the_field', off: 'bye', is_extra: true })).toBeNull();
});
