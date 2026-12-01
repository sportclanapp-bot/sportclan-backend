/**
 * E64 final fixes 52 (Dipak's change, 1 Dec 2026): the pad asks "Which batter is out?" on EVERY obstructing-the-field
 * dismissal (fair ball, wide, no-ball, free hit, byes, leg-byes). The server already took the non-striker
 * (`out_batsman_id`, both batters named — decisions 39 / 58); these pin what it records for the new shapes:
 *  - a fair ball: a dot ball the STRIKER faced (a ball of the over), the non-striker out with no ball faced;
 *  - a wide: the wide's penalty (the bowler's), no ball faced, the wicket no further ball;
 *  - a no-ball: the no-ball's penalty (the bowler's), the striker faced it, a free hit next — on which the
 *    non-striker can be out obstructing too;
 * never the bowler's wicket; team total / wickets; the timeline names the batter out; an older app (no
 * out_batsman_id) still has the striker out.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket', is_active: true })) }));
// eslint-disable-next-line import/first
import { aggregateCricketPlayers, validateScoringEvent } from '../controllers/scoring.controller';
import { sideTotals, freeHitNext, asksWhichBatter as asksRule } from '../utils/cricketRules';
import { timelineLine } from '../utils/commentary';

const S = 'bat-s', N = 'bat-n', BW = 'bowl-1';
const base = { team_side: 'A', batsman_id: S, batsman_name: 'Sam', non_striker_id: N, non_striker_name: 'Nat', bowler_id: BW, bowler_name: 'Bo' };
const ev = (event_type: string, p: Record<string, unknown>) => ({ event_type, payload: { ...base, ...p } });
const natOut = { wicket_type: 'obstructing_the_field', out_batsman_id: N, out_batsman_name: 'Nat' };
const line = (evs: unknown[], id: string) => aggregateCricketPlayers(evs as never)[id]!;

// L3 FF-N6: the ball is no parameter (it doesn't matter); L3 FF-N5: handled the ball asks too (was false here).
// (Called through a loose type, so the same lines compile against the rule before FF-N6.)
const asksWhichBatter = asksRule as unknown as (kind: unknown) => boolean;
test('the shared rule: which batter is asked for obstructing (off every ball), a run-out and handled the ball; no other kind', () => {
  expect(asksWhichBatter('obstructing_the_field')).toBe(true);
  expect(asksWhichBatter('run_out')).toBe(true);
  expect(asksWhichBatter('handled_the_ball')).toBe(true);
  expect(asksWhichBatter('stumped')).toBe(false);
  expect(asksWhichBatter('hit_the_ball_twice')).toBe(false);
  expect(asksWhichBatter('caught')).toBe(false);
});

test('a fair ball: Nat out (no ball faced), Sam faced the dot ball and is not out; 0 runs, 1 ball, 1 wicket; Bo 1 ball, 0 runs, no wicket', () => {
  const evs = [ev('wicket', natOut)];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 0, balls: 1, wickets: 1 });
  const n = line(evs, N), s = line(evs, S), b = line(evs, BW);
  expect([n.out, n.dismissal, n.balls, n.runs]).toEqual([true, 'obstructing_the_field', 0, 0]);
  expect(n.dismissal_bowler).toBeUndefined(); // no "b Bo" on the card
  expect([s.out ?? false, s.balls, s.runs]).toEqual([false, 1, 0]);
  expect([b.bowl_balls, b.bowl_runs, b.bowl_wickets]).toEqual([1, 0, 0]);
});

test('a wide: the wide (1) is Bo\'s run, no ball of the over; Nat out, Sam faced nothing; 1 run, 0 balls, 1 wicket', () => {
  const evs = [ev('extra', { type: 'Wd', runs: 1, penalty: 1, is_extra: true }), ev('wicket', { ...natOut, off: 'wide', is_extra: true })];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 1, balls: 0, wickets: 1 });
  const n = line(evs, N), s = line(evs, S), b = line(evs, BW);
  expect([n.out, n.balls, n.runs]).toEqual([true, 0, 0]);
  expect([s.out ?? false, s.balls, s.runs]).toEqual([false, 0, 0]);
  expect([b.bowl_balls, b.bowl_runs, b.bowl_wickets]).toEqual([0, 1, 0]);
});

test('a no-ball: Bo\'s run, no ball of the over; Sam faced it (not out); Nat out with no ball faced; a free hit next', () => {
  const evs = [ev('extra', { type: 'Nb', runs: 1, penalty: 1, is_extra: true }), ev('wicket', { ...natOut, off: 'no_ball', is_extra: true })];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 1, balls: 0, wickets: 1 });
  const n = line(evs, N), s = line(evs, S), b = line(evs, BW);
  expect([n.out, n.balls, n.runs]).toEqual([true, 0, 0]);
  expect([s.out ?? false, s.balls, s.runs]).toEqual([false, 1, 0]);
  expect([b.bowl_balls, b.bowl_runs, b.bowl_wickets]).toEqual([0, 1, 0]);
  expect(freeHitNext(evs, 'A')).toBe(true);
});

test('an older app (no out_batsman_id) off a fair ball: Sam out, as before', () => {
  const evs = [ev('wicket', { wicket_type: 'obstructing_the_field' })];
  expect([line(evs, S).out, line(evs, S).balls]).toEqual([true, 1]);
  expect(line(evs, N)?.out ?? false).toBe(false);
});

test('the timeline names Nat (not Sam) for the fair-ball and the no-ball shapes', () => {
  for (const p of [{ ...base, ...natOut }, { ...base, ...natOut, off: 'no_ball', is_extra: true }]) {
    const t = timelineLine('wicket', p, { sport: 'cricket' } as never).text;
    expect(t).toMatch(/Nat/);
    expect(t).toMatch(/obstructing the field/);
    expect(t).not.toMatch(/Sam/);
  }
});

test('the scoring API takes Nat out obstructing off a fair ball, a wide, a no-ball and on the free hit after it', async () => {
  const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000ff052';
  const match = { id: M, sport_id: 's-cr', status: 'live', tournament_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Lions', team_b_name: 'Tigers', format: 'T20', overs: 2, rules: { style: 'limited', overs: 2 } };
  db = fakeDb({ matches: [match], match_events: [], match_participants: [] });
  const ok = async (body: { event_type: string; payload: Record<string, unknown> }) => validateScoringEvent(M, match as never, body as never);
  expect(await ok(ev('wicket', natOut))).toBeNull();
  expect(await ok(ev('wicket', { ...natOut, off: 'wide', is_extra: true }))).toBeNull();
  expect(await ok(ev('wicket', { ...natOut, off: 'no_ball', is_extra: true }))).toBeNull();
  // a free hit (the last delivery a no-ball): obstructing by the non-striker off the free hit is taken
  db = fakeDb({ matches: [match], match_events: [{ id: 'e1', match_id: M, event_type: 'extra', payload: { ...base, type: 'Nb', runs: 1, penalty: 1, is_extra: true }, created_at: '2026-12-01T10:00:00Z' }], match_participants: [] });
  expect(await ok(ev('wicket', natOut))).toBeNull();
  // still refused: a batter who isn't at the other end
  expect((await ok(ev('wicket', { ...natOut, out_batsman_id: 'someone-else' })))?.body?.code).toBe('BAD_WICKET');
});
