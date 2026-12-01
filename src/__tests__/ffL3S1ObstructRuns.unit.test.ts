/**
 * E64 final fixes L3 FF-S1 (decided: Dipak asked for correct runs, 1 Dec 2026): runs completed before an obstruction
 * count. The pad now asks them off every ball: off a fair ball they ride on the wicket (`runs`, as a run-out's —
 * off the bat: the striker's runs, charged to the bowler); off a no-ball on the Nb extra (off the bat); off a wide on
 * the Wd (wides). The shared `wicketRuns` reads them for obstructing the field too; an older app sent none and
 * nothing changes for it. Never the bowler's wicket.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket', is_active: true })) }));
// eslint-disable-next-line import/first
import { aggregateCricketPlayers, recomputeSummary, validateScoringEvent } from '../controllers/scoring.controller';
import { sideTotals, wicketRuns } from '../utils/cricketRules';
import { timelineLine } from '../utils/commentary';

const S = 'bat-s', N = 'bat-n', BW = 'bowl-1';
const base = { team_side: 'A', batsman_id: S, batsman_name: 'Sam', non_striker_id: N, non_striker_name: 'Nat', bowler_id: BW, bowler_name: 'Bo' };
const ev = (event_type: string, p: Record<string, unknown>) => ({ event_type, payload: { ...base, ...p } });
const natOut = { wicket_type: 'obstructing_the_field', out_batsman_id: N, out_batsman_name: 'Nat' };
const lines = (evs: unknown[]) => aggregateCricketPlayers(evs as never);

test('wicketRuns reads the runs of an obstruction (as a run-out\'s); none sent (an older app) = 0; other kinds 0', () => {
  expect(wicketRuns({ wicket_type: 'obstructing_the_field', runs: 2 })).toBe(2);
  expect(wicketRuns({ wicket_type: 'obstructing_the_field' })).toBe(0);
  expect(wicketRuns({ wicket_type: 'run_out', runs: 1 })).toBe(1);
  expect(wicketRuns({ wicket_type: 'caught', runs: 2 })).toBe(0);
  expect(wicketRuns({ wicket_type: 'handled_the_ball', runs: 2 })).toBe(0);
});

test('a fair ball, 1 run, then Nat out: the run is Sam\'s (1 off 1) and Bo\'s (1 ball, 1 run, no wicket); 1/1 off 1 ball', () => {
  const evs = [ev('wicket', { ...natOut, runs: 1 })];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 1, balls: 1, wickets: 1 });
  const p = lines(evs);
  expect([p[S]!.out ?? false, p[S]!.runs, p[S]!.balls]).toEqual([false, 1, 1]);
  expect([p[N]!.out, p[N]!.runs, p[N]!.balls]).toEqual([true, 0, 0]);
  expect([p[BW]!.bowl_balls, p[BW]!.bowl_runs, p[BW]!.bowl_wickets]).toEqual([1, 1, 0]);
});

test('a fair ball, 2 runs, the striker out obstructing: his 2 runs count, he is out', () => {
  const evs = [ev('wicket', { wicket_type: 'obstructing_the_field', runs: 2 })];
  const p = lines(evs);
  expect([p[S]!.out, p[S]!.runs, p[S]!.balls]).toEqual([true, 2, 1]);
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 2, balls: 1, wickets: 1 });
});

test('a no-ball, 2 runs (Nb 3), then Nat out: Sam 2 off 1, Bo 3 runs 0 balls; 3/1, no ball of the over', () => {
  const evs = [ev('extra', { type: 'Nb', runs: 3, penalty: 1, is_extra: true }), ev('wicket', { ...natOut, off: 'no_ball', is_extra: true })];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 3, balls: 0, wickets: 1 });
  const p = lines(evs);
  expect([p[S]!.runs, p[S]!.balls]).toEqual([2, 1]);
  expect([p[BW]!.bowl_balls, p[BW]!.bowl_runs, p[BW]!.bowl_wickets]).toEqual([0, 3, 0]);
});

test('a wide, 1 run (Wd 2), then Nat out: 2 wides, Bo\'s; Sam nothing; 2/1', () => {
  const evs = [ev('extra', { type: 'Wd', runs: 2, penalty: 1, is_extra: true }), ev('wicket', { ...natOut, off: 'wide', is_extra: true })];
  expect(sideTotals(evs as never, 'A', 10)).toEqual({ runs: 2, balls: 0, wickets: 1 });
  const p = lines(evs);
  expect([p[S]!.runs, p[S]!.balls]).toEqual([0, 0]);
  expect([p[BW]!.bowl_runs, p[BW]!.bowl_wickets]).toEqual([2, 0]);
});

test('the score summary and the timeline carry the run; the API takes it', async () => {
  const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000ff5a1';
  const match = { id: M, sport_id: 's-cr', status: 'live', tournament_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Lions', team_b_name: 'Tigers', format: 'T20', overs: 2, rules: { style: 'limited', overs: 2 }, score_summary: {} };
  db = fakeDb({ matches: [match], match_events: [{ id: 'e1', match_id: M, event_type: 'wicket', payload: { ...base, ...natOut, runs: 1 }, created_at: '2026-12-01T10:00:00Z', clock_seconds: null, period: null }], match_participants: [] });
  const sum = await recomputeSummary(M, { persist: false });
  expect([sum?.A?.runs, sum?.A?.wickets]).toEqual([1, 1]);
  expect(timelineLine('wicket', { ...base, ...natOut, runs: 1 }, { sport: 'cricket' } as never).text).toMatch(/Nat — obstructing the field — 1 run/);
  expect(await validateScoringEvent(M, match as never, { event_type: 'wicket', payload: { ...base, ...natOut, runs: 1 } } as never)).toBeNull();
});
