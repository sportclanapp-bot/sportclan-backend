/**
 * E64 final 39 (Dipak's decision, 1 Dec 2026): obstructing the field while running byes / leg-byes can be of
 * EITHER batter. The pad asks "Which batter is out?" and sends the non-striker as `out_batsman_id` (the run-out's
 * F141 field); the server records that batter out. Runs completed are byes / leg-byes (extras: not the batter's,
 * not the bowler's), the striker faced the ball, the wicket is the team's and NOT the bowler's. An older app sends no
 * choice: the striker is out, as before (D-28).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket', is_active: true })) }));
// eslint-disable-next-line import/first
import { aggregateCricketPlayers, validateScoringEvent } from '../controllers/scoring.controller';
import { wicketShapeProblem, sideTotals, outBatterOf, bowlerCredited } from '../utils/cricketRules';
import { timelineLine } from '../utils/commentary';

const S = 'bat-s', N = 'bat-n', BW = 'bowl-1';
const base = { team_side: 'A', batsman_id: S, batsman_name: 'Sam', non_striker_id: N, non_striker_name: 'Nat', bowler_id: BW, bowler_name: 'Bo' };
const ev = (event_type: string, p: Record<string, unknown>) => ({ event_type, payload: { ...base, ...p } });
const nonStrikerOut = { wicket_type: 'obstructing_the_field', is_extra: true, out_batsman_id: N, out_batsman_name: 'Nat' };

test('the rule: obstructing the field can name the non-striker (off byes, leg-byes, or a fair ball when no runs were completed)', () => {
  expect(wicketShapeProblem({ ...base, ...nonStrikerOut, off: 'bye' })).toBeNull();
  expect(wicketShapeProblem({ ...base, ...nonStrikerOut, off: 'leg_bye' })).toBeNull();
  expect(wicketShapeProblem({ ...base, wicket_type: 'obstructing_the_field', out_batsman_id: N })).toBeNull(); // 0 runs: a fair ball
  // validated: the striker named as "the other one", or a batter who isn't at the other end
  expect(wicketShapeProblem({ ...base, ...nonStrikerOut, off: 'bye', out_batsman_id: S })).toBe('Name the batter at the other end who was out obstructing the field.');
  expect(wicketShapeProblem({ ...base, ...nonStrikerOut, off: 'bye', out_batsman_id: 'someone-else' })).toBe('The batter out obstructing the field is the striker or the non-striker.');
  // still only a run-out or obstructing can be of the other batter
  expect(wicketShapeProblem({ ...base, wicket_type: 'caught', out_batsman_id: N })).toBe('Only a run-out, obstructing the field or handled the ball can be of the batter at the other end.'); // L3 FF-N5
});

test.each([['B', 'bye'], ['Lb', 'leg_bye']])('%s: 1 run, then the NON-STRIKER out obstructing: Nat out, Sam faced (not out); 1 extra, 1 ball, 1 wicket; not the bowler\'s', (type, off) => {
  const evs = [ev('extra', { type, runs: 1, is_extra: true }), ev('wicket', { ...nonStrikerOut, off })];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 1, balls: 1, wickets: 1 });
  const p = aggregateCricketPlayers(evs);
  expect([p[N]!.out, p[N]!.dismissal, p[N]!.balls, p[N]!.runs]).toEqual([true, 'obstructing_the_field', 0, 0]);
  expect([p[S]!.out, p[S]!.balls, p[S]!.runs]).toEqual([false, 1, 0]); // faced it; the run is an extra
  expect([p[BW]!.bowl_balls, p[BW]!.bowl_runs, p[BW]!.bowl_wickets]).toEqual([1, 0, 0]); // byes aren't his; nor is the wicket
  expect(p[N]!.dismissal_bowler).toBeUndefined(); // no "b Bo" on the card
  expect(bowlerCredited('obstructing_the_field')).toBe(false);
});

test('the striker chosen (or an older app that sends no choice): the striker is out, as D-28', () => {
  const evs = [ev('extra', { type: 'B', runs: 2, is_extra: true }), ev('wicket', { wicket_type: 'obstructing_the_field', off: 'bye', is_extra: true })];
  expect(outBatterOf(evs[1]!.payload).id).toBe(S);
  const p = aggregateCricketPlayers(evs);
  expect([p[S]!.out, p[S]!.balls, p[S]!.runs]).toEqual([true, 1, 0]);
  expect(p[N]?.out ?? false).toBe(false);
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 2, balls: 1, wickets: 1 });
});

test('the timeline names the batter who was out', () => {
  const line = timelineLine('wicket', { ...base, ...nonStrikerOut, off: 'leg_bye' }, { sport: 'cricket' } as never).text;
  expect(line).toMatch(/Nat/);
  expect(line).toMatch(/obstructing the field/);
  expect(line).toMatch(/· while running leg-byes/);
  expect(line).not.toMatch(/Sam/);
});

test('the scoring API takes the non-striker out obstructing (it answered 400 BAD_WICKET), and refuses a batter who isn\'t at the other end', async () => {
  const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000f0039';
  const match = { id: M, sport_id: 's-cr', status: 'live', tournament_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Lions', team_b_name: 'Tigers', format: 'T20', overs: 2, rules: { style: 'limited', overs: 2 } };
  db = fakeDb({ matches: [match], match_events: [{ id: 'e1', match_id: M, event_type: 'extra', payload: { ...base, type: 'B', runs: 1, is_extra: true }, created_at: '2026-12-01T10:00:00Z' }], match_participants: [] });
  expect(await validateScoringEvent(M, match as never, { event_type: 'wicket', payload: { ...base, ...nonStrikerOut, off: 'bye' } } as never)).toBeNull();
  const bad = await validateScoringEvent(M, match as never, { event_type: 'wicket', payload: { ...base, ...nonStrikerOut, off: 'bye', out_batsman_id: 'someone-else' } } as never);
  expect(bad?.body?.code).toBe('BAD_WICKET');
  // an older app: no out_batsman_id — taken, as before
  expect(await validateScoringEvent(M, match as never, { event_type: 'wicket', payload: { ...base, wicket_type: 'obstructing_the_field', off: 'bye', is_extra: true } } as never)).toBeNull();
});
