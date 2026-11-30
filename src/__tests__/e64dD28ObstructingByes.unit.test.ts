/**
 * E64 decisions D-28 (G4-003, Dipak 30 Nov 2026): obstructing the field while running byes / leg-byes is allowed (the
 * Laws allow it; it was refused 400 BAD_WICKET). As G-05's run-out: the bye / leg-bye is the delivery (a ball of the
 * over, its runs extras — not the batter's, not the bowler's), then the obstruction, no further ball, a team wicket
 * that is NOT the bowler's (NEW-2's rule). Stumped / caught etc. off byes are still refused.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket', is_active: true })) }));
// eslint-disable-next-line import/first
import { aggregateCricketPlayers, validateScoringEvent } from '../controllers/scoring.controller';
import { wicketShapeProblem, offBallsFor, sideTotals, bowlerCredited } from '../utils/cricketRules';
import { timelineLine } from '../utils/commentary';

const S = 'bat-s', N = 'bat-n', BW = 'bowl-1';
const base = { team_side: 'A', batsman_id: S, batsman_name: 'Sam', non_striker_id: N, non_striker_name: 'Nat', bowler_id: BW, bowler_name: 'Bo' };
const ev = (event_type: string, p: Record<string, unknown>) => ({ event_type, payload: { ...base, ...p } });

test('the rule: obstructing the field can be off byes / leg-byes; stumped, caught, handled the ball can\'t', () => {
  expect(wicketShapeProblem({ wicket_type: 'obstructing_the_field', off: 'bye', is_extra: true })).toBeNull();
  expect(wicketShapeProblem({ wicket_type: 'obstructing_the_field', off: 'leg_bye', is_extra: true })).toBeNull();
  expect(offBallsFor('obstructing_the_field')).toEqual(['wide', 'no_ball', 'bye', 'leg_bye']);
  for (const k of ['stumped', 'caught', 'handled_the_ball', 'hit_wicket']) {
    expect(wicketShapeProblem({ wicket_type: k, off: 'bye', is_extra: true })).toBe('Off byes or leg-byes a batter can only be run out or out obstructing the field.');
  }
  expect(wicketShapeProblem({ wicket_type: 'obstructing_the_field', off: 'bye' })).toBe('A wicket off a wide, a no-ball, byes or leg-byes is no ball of the over.');
});

test.each([['B', 'bye'], ['Lb', 'leg_bye']])('%s: 1 run, then the striker out obstructing: 1 extra, 1 ball, 1 wicket; not the bowler\'s', (type, off) => {
  const evs = [ev('extra', { type, runs: 1, is_extra: true }), ev('wicket', { wicket_type: 'obstructing_the_field', off, is_extra: true })];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 1, balls: 1, wickets: 1 });
  const p = aggregateCricketPlayers(evs);
  expect([p[S]!.balls, p[S]!.runs, p[S]!.out, p[S]!.dismissal]).toEqual([1, 0, true, 'obstructing_the_field']); // faced it; the run is an extra
  expect([p[BW]!.bowl_balls, p[BW]!.bowl_runs, p[BW]!.bowl_wickets]).toEqual([1, 0, 0]); // byes aren't his; nor is the wicket
  expect(bowlerCredited('obstructing_the_field')).toBe(false);
});

test('the timeline says it', () => {
  expect(timelineLine('wicket', { ...base, wicket_type: 'obstructing_the_field', off: 'bye', is_extra: true }, { sport: 'cricket' } as never).text).toMatch(/· while running byes/);
});

test('the scoring API takes it (it answered 400 BAD_WICKET); stumped off a bye is still refused', async () => {
  const M = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000d28';
  const match = { id: M, sport_id: 's-cr', status: 'live', tournament_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Lions', team_b_name: 'Tigers', format: 'T20', overs: 2, rules: { style: 'limited', overs: 2 } };
  db = fakeDb({ matches: [match], match_events: [{ id: 'e1', match_id: M, event_type: 'extra', payload: { ...base, type: 'B', runs: 1, is_extra: true }, created_at: '2026-11-30T10:00:00Z' }], match_participants: [] });
  const ok = await validateScoringEvent(M, match as never, { event_type: 'wicket', payload: { ...base, wicket_type: 'obstructing_the_field', off: 'bye', is_extra: true } } as never);
  expect(ok).toBeNull(); // valid: nothing to refuse
  const no = await validateScoringEvent(M, match as never, { event_type: 'wicket', payload: { ...base, wicket_type: 'stumped', off: 'bye', is_extra: true } } as never);
  expect(no?.body?.code).toBe('BAD_WICKET');
});
