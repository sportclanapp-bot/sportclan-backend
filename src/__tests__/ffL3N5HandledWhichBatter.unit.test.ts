/**
 * E64 final fixes L3 FF-N5: handled the ball is part of obstructing the field since 2017 and either batter can do it
 * (the non-striker returning the ball to a fielder unasked). The pad asks "Which batter is out?" for it too, and the
 * server takes `out_batsman_id` for it as for obstructing (both batters named). Not the bowler's wicket; an older app
 * (no out_batsman_id) has the striker out, as before.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket', is_active: true })) }));
// eslint-disable-next-line import/first
import { aggregateCricketPlayers, validateScoringEvent } from '../controllers/scoring.controller';
import * as rules from '../utils/cricketRules';
import { timelineLine } from '../utils/commentary';

// called through a loose type: the same line compiles against the rule before L3 FF-N6 (which took `off` too)
const asks = rules.asksWhichBatter as unknown as (kind: unknown, off?: unknown) => boolean;
const S = 'bat-s', N = 'bat-n', BW = 'bowl-1';
const base = { team_side: 'A', batsman_id: S, batsman_name: 'Sam', non_striker_id: N, non_striker_name: 'Nat', bowler_id: BW, bowler_name: 'Bo' };
const natHandled = { wicket_type: 'handled_the_ball', out_batsman_id: N, out_batsman_name: 'Nat' };

test('the pad asks which batter for handled the ball (off a fair ball, a wide, a no-ball)', () => {
  for (const off of [null, 'wide', 'no_ball']) expect(asks('handled_the_ball', off)).toBe(true);
});

test('the shared rule takes Nat out handled the ball; refuses the striker as "the other one", a batter not at the other end, one batter named', () => {
  expect(rules.wicketShapeProblem({ ...base, ...natHandled })).toBeNull();
  expect(rules.wicketShapeProblem({ ...base, ...natHandled, off: 'no_ball', is_extra: true })).toBeNull();
  expect(rules.wicketShapeProblem({ ...base, ...natHandled, out_batsman_id: S })).toBe('Name the batter at the other end who handled the ball.');
  expect(rules.wicketShapeProblem({ ...base, ...natHandled, out_batsman_id: 'someone-else' })).toBe('The batter out handled the ball is the striker or the non-striker.');
  expect(rules.wicketShapeProblem({ ...natHandled, batsman_id: S })).toBe('Name both batters for handled the ball by the batter at the other end.');
  expect(rules.wicketShapeProblem({ ...base, wicket_type: 'hit_the_ball_twice', out_batsman_id: N })).toBe('Only a run-out, obstructing the field or handled the ball can be of the batter at the other end.');
});

test('a fair ball, Nat out handled the ball: Nat out (0 balls), Sam faced it, Bo 1 ball no wicket; the timeline names Nat', () => {
  const evs = [{ event_type: 'wicket', payload: { ...base, ...natHandled } }];
  const p = aggregateCricketPlayers(evs as never);
  expect([p[N]!.out, p[N]!.dismissal, p[N]!.balls]).toEqual([true, 'handled_the_ball', 0]);
  expect([p[S]!.out ?? false, p[S]!.balls]).toEqual([false, 1]);
  expect([p[BW]!.bowl_balls, p[BW]!.bowl_wickets]).toEqual([1, 0]);
  const t = timelineLine('wicket', { ...base, ...natHandled }, { sport: 'cricket' } as never).text;
  expect(t).toMatch(/Nat — handled the ball/);
  expect(t).not.toMatch(/Sam/);
});

test('the scoring API takes it (it answered 400 BAD_WICKET); an older app\'s handled the ball (no choice) as before', async () => {
  const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000ff5a5';
  const match = { id: M, sport_id: 's-cr', status: 'live', tournament_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Lions', team_b_name: 'Tigers', format: 'T20', overs: 2, rules: { style: 'limited', overs: 2 } };
  db = fakeDb({ matches: [match], match_events: [], match_participants: [] });
  expect(await validateScoringEvent(M, match as never, { event_type: 'wicket', payload: { ...base, ...natHandled } } as never)).toBeNull();
  expect(await validateScoringEvent(M, match as never, { event_type: 'wicket', payload: { ...base, wicket_type: 'handled_the_ball' } } as never)).toBeNull();
  const old = aggregateCricketPlayers([{ event_type: 'wicket', payload: { ...base, wicket_type: 'handled_the_ball' } }] as never);
  expect(old[S]!.out).toBe(true);
});
