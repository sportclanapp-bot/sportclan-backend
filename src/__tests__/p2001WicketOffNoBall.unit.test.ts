/**
 * P2-001 (E64 Phase 2 pair tests, pad rows 26/29/56/61/71/85): off a no-ball a batter can be run out,
 * out obstructing the field (handled the ball is part of it) or hit the ball twice (Law 21.18); off a
 * wide: stumped, run out, hit wicket or obstructing the field (Law 22.7). The server refused all but the
 * run-out off a no-ball ("Off a no-ball a batter can only be run out.").
 */
import { wicketShapeProblem, WICKET_OFF } from '../utils/cricketRules';

const w = (wicket_type: string, off: 'wide' | 'no_ball') => wicketShapeProblem({ wicket_type, off, is_extra: true });

test('off a no-ball: run out, obstructing, handled the ball, hit the ball twice are possible', () => {
  for (const k of ['run_out', 'obstructing_the_field', 'handled_the_ball', 'hit_the_ball_twice']) expect([k, w(k, 'no_ball')]).toEqual([k, null]);
});
test('off a no-ball: still not bowled, caught, lbw, stumped, hit wicket', () => {
  for (const k of ['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket']) expect(w(k, 'no_ball')).toMatch(/Off a no-ball a batter can only be run out, out obstructing the field or hit the ball twice\./);
});
test('off a wide: obstructing the field (and handled the ball) too; not hit the ball twice, bowled, caught', () => {
  for (const k of ['stumped', 'run_out', 'hit_wicket', 'obstructing_the_field', 'handled_the_ball']) expect([k, w(k, 'wide')]).toEqual([k, null]);
  for (const k of ['hit_the_ball_twice', 'bowled', 'caught', 'lbw']) expect(w(k, 'wide')).toMatch(/Off a wide a batter can only be stumped, run out, out hit wicket or obstructing the field\./);
});
test('the lists the app mirrors', () => {
  // + E64 gaps G-05 (approved 30 Nov): a run-out while running byes / leg-byes.
  expect(WICKET_OFF).toEqual({ wide: ['stumped', 'runout', 'hitwicket', 'obstructingthefield', 'handledtheball'], no_ball: ['runout', 'obstructingthefield', 'handledtheball', 'hittheballtwice'], bye: ['runout', 'obstructingthefield'], leg_bye: ['runout', 'obstructingthefield'] }); // D-28: obstructing while running byes too
});
