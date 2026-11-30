/**
 * E64 decisions · L3 DC-4 / DC-10: the push names were kept per MATCH for 10 minutes — a typed name corrected
 * mid-match ("Hil Boys" → "Hill Boys") or a team swapped on a fixture kept the old name in every wicket and
 * goal push until it expired, and a failed read was kept as "no names" ("Team A" for 10 minutes). Now the
 * match row's typed names (read with each push) are used as they are; only a registered team's name is kept,
 * by team id; a failed read is never kept.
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

const M = '22222222-2222-4222-8222-000000000001';
const row = (extra: object) => ({ id: M, created_by: ME, umpire_id: null, score_summary: { A: { runs: 45, wickets: 3 }, B: { runs: 10, wickets: 1 } }, sport_id: 'sp', status: 'live', is_ranked: false, tournament_id: null, voided_at: null, team_a_id: null, team_b_id: null, team_a_name: null, team_b_name: null, rules: null, ...extra });
const wicket = (side: 'A' | 'B') => ({ event_type: 'wicket', payload: { team_side: side, wicket_type: 'bowled', batsman_name: 'Ravi', batter_runs: 4 } });
const push = async (side: 'A' | 'B') => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), set: jest.fn(), on: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await createEvent({ userId: ME, params: { matchId: M }, query: {}, body: wicket(side), headers: { 'x-device-id': 'dev-1' }, get: () => 'dev-1', header: () => 'dev-1' } as never, r);
  await new Promise((ok) => setTimeout(ok, 0));
  return mockTitles.filter((t) => t.title === 'Wicket!').pop()?.body;
};
beforeEach(() => { mockLog = []; mockTitles.length = 0; mockTeamsFail = false; (matchNames as unknown as { forgetTeamNames?: () => void }).forgetTeamNames?.(); (matchNames as unknown as { forgetMatchSideNames?: () => void }).forgetMatchSideNames?.(); });

test('a typed name corrected mid-match shows in the very next push', async () => {
  mockMatch = row({ team_a_name: 'Camp XI', team_b_name: 'Hil Boys' });
  expect(await push('B')).toBe('Ravi out for 4 | Hil Boys 10/1');
  mockMatch = row({ team_a_name: 'Camp XI', team_b_name: 'Hill Boys' });
  expect(await push('B')).toBe('Ravi out for 4 | Hill Boys 10/1');
});

test('a team swapped on the fixture shows at once', async () => {
  mockMatch = row({ team_a_id: TA, team_b_id: TB });
  expect(await push('B')).toBe('Ravi out for 4 | Deccan Daredevils 10/1');
  mockMatch = row({ team_a_id: TA, team_b_id: TC });
  expect(await push('B')).toBe('Ravi out for 4 | Camp Cavaliers 10/1');
});

test('a registered team\'s name is read once and kept (not once a ball)', async () => {
  mockMatch = row({ team_a_id: TA, team_b_id: TB });
  await push('A'); await push('A'); await push('B');
  expect(mockLog.filter((q) => q[0] === 'from:teams')).toHaveLength(1);
});

test('a failed read is not kept: the next push reads again and names the team', async () => {
  mockMatch = row({ team_a_id: TA, team_b_id: TB });
  mockTeamsFail = true;
  expect(await push('A')).toBe('Ravi out for 4 | Home team 45/3'); // E64 final h: not "Team A"
  mockTeamsFail = false;
  expect(await push('A')).toBe('Ravi out for 4 | Shivajinagar Strikers 45/3');
});
