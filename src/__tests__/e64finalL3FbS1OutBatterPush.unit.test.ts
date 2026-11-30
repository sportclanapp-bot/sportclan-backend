/**
 * E64 final · L3 FB-S1: the wicket push and the Scoring log named the STRIKER when the non-striker was out (an F141
 * run-out, and since decision 39 obstructing the field off byes / leg-byes): "Wicket! Sam out for 12" while Sam
 * batted on. They name the batter out (out_batsman_id / out_batsman_name), with that batter's runs.
 */
type Q = string[];
let mockLog: Q[] = [];
const mockTitles: Array<{ title: string; body: string }> = [];
const TA = 'dddddddd-dddd-4ddd-8ddd-000000000001'; const TB = 'dddddddd-dddd-4ddd-8ddd-000000000002'; const TC = 'dddddddd-dddd-4ddd-8ddd-000000000003';
const ME = '11111111-1111-4111-8111-111111111111';
let mockMatch: Record<string, unknown> = {};
let mockTeamsFail = false;
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    const q: string[] = [`from:${t}`];
    mockLog.push(q);
    const chain: any = {};
    for (const m of ['select', 'in', 'not', 'eq', 'neq', 'is', 'limit', 'maybeSingle', 'single', 'update', 'delete', 'order', 'or', 'range', 'gt', 'gte', 'lt', 'lte', 'upsert', 'insert']) {
      chain[m] = jest.fn((...a: unknown[]) => { q.push(`${m}:${JSON.stringify(a)}`); return chain; });
    }
    chain.then = (ok: (v: unknown) => unknown) => {
      const single = q.some((c) => c.startsWith('maybeSingle') || c.startsWith('single'));
      if (t === 'teams' && mockTeamsFail) return Promise.resolve(ok({ data: null, error: { message: 'timeout' } }));
      let data: unknown = single ? null : [];
      if (t === 'matches') data = single ? mockMatch : [mockMatch];
      if (t === 'teams') data = [{ id: 'dddddddd-dddd-4ddd-8ddd-000000000001', name: 'Shivajinagar Strikers' }, { id: 'dddddddd-dddd-4ddd-8ddd-000000000002', name: 'Deccan Daredevils' }, { id: 'dddddddd-dddd-4ddd-8ddd-000000000003', name: 'Camp Cavaliers' }]
        .filter((x) => q.some((c) => c.startsWith('in:') && c.includes(x.id)));
      if (t === 'match_participants' || t === 'match_followers') data = [{ user_id: '33333333-3333-4333-8333-333333333333' }];
      return Promise.resolve(ok({ data, error: null, count: 1 }));
    };
    return chain;
  };
  return { supabase: { from: jest.fn(start), rpc: jest.fn(async () => ({ data: { event: { id: 'e1' }, was_new: true }, error: null })) } };
});
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket' })) }));
jest.mock('../utils/singles', () => ({ ...jest.requireActual('../utils/singles'), pendingRankedOpponent: jest.fn(async () => ({ pending: false, opponentName: null })) }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async (_ids: string[], n: { title: string; body: string }) => { mockTitles.push({ title: n.title, body: n.body }); }) }));
// eslint-disable-next-line import/first
import { createEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import * as matchNames from '../utils/matchNames';

// eslint-disable-next-line import/first
import { describeEvent, editLine } from '../utils/editLog';

const M = '22222222-2222-4222-8222-0000000fb5a1';
const S = '44444444-4444-4444-8444-000000000001'; const N = '44444444-4444-4444-8444-000000000002';
const row = { id: M, created_by: ME, umpire_id: null, sport_id: 'sp', status: 'live', is_ranked: false, tournament_id: null, voided_at: null, team_a_id: null, team_b_id: null, team_a_name: 'Lions', team_b_name: 'Tigers', rules: null,
  score_summary: { A: { runs: 45, wickets: 3 }, B: { runs: 0, wickets: 0 }, players: { [S]: { name: 'Sam', runs: 12 }, [N]: { name: 'Nat', runs: 7 } } } };
const push = async (payload: Record<string, unknown>) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), set: jest.fn(), on: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await createEvent({ userId: ME, params: { matchId: M }, query: {}, body: { event_type: 'wicket', payload: { team_side: 'A', batsman_id: S, batsman_name: 'Sam', non_striker_id: N, non_striker_name: 'Nat', ...payload } }, headers: { 'x-device-id': 'dev-1' }, get: () => 'dev-1', header: () => 'dev-1' } as never, r);
  await new Promise((ok) => setTimeout(ok, 0));
  return mockTitles.filter((t) => t.title === 'Wicket!').pop()?.body;
};
beforeEach(() => { mockLog = []; mockTitles.length = 0; mockMatch = row; (matchNames as unknown as { forgetTeamNames?: () => void }).forgetTeamNames?.(); });

test('the non-striker out obstructing: the push names Nat and Nat\'s runs', async () => {
  expect(await push({ wicket_type: 'obstructing_the_field', out_batsman_id: N, out_batsman_name: 'Nat' })).toBe('Nat out for 7 | Lions 45/3');
});
test('the non-striker run out: the same', async () => {
  expect(await push({ wicket_type: 'run_out', out_batsman_id: N, out_batsman_name: 'Nat' })).toBe('Nat out for 7 | Lions 45/3');
});
test('the striker out (no out_batsman_id): unchanged', async () => {
  expect(await push({ wicket_type: 'bowled' })).toBe('Sam out for 12 | Lions 45/3');
});
test('the Scoring log names the batter out', () => {
  const ctx = { sport: 'cricket', teamA: 'Lions', teamB: 'Tigers' };
  const p = { team_side: 'A', batsman_name: 'Sam', wicket_type: 'obstructing_the_field', out_batsman_id: N, out_batsman_name: 'Nat' };
  expect(describeEvent('wicket', p, ctx)).toBe('wicket — Nat (obstructing the field)');
  expect(editLine({ id: 'a', action: 'undo', changed_by: ME, created_at: '', old_payload: { ...p, event_type: 'wicket' } } as never, 'Priya', ctx)).not.toMatch(/Sam/);
  expect(describeEvent('wicket', { team_side: 'A', batsman_name: 'Sam', wicket_type: 'bowled' }, ctx)).toBe('wicket — Sam (bowled)');
});
