/**
 * E64 decisions D-30 · pushes. A match between REGISTERED teams stores no names on its row (they're attached
 * when read), so the live pushes read "Team A": the start ("Team A vs Team B is under way"), every wicket /
 * goal ("… | Team A 45/3"), basketball's quarter. They name the teams now — and the teams are read once per
 * match and kept, not once a ball (a hot path).
 */
type Q = string[];
let mockLog: Q[] = [];
let mockSlug = 'cricket';
const mockTitles: Array<{ title: string; body: string }> = [];
const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const TA = 'dddddddd-dddd-4ddd-8ddd-000000000001'; const TB = 'dddddddd-dddd-4ddd-8ddd-000000000002';
const ME = '11111111-1111-4111-8111-111111111111'; const FAN = '33333333-3333-4333-8333-333333333333';
let mockMatch: Record<string, unknown> = {};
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
      let data: unknown = single ? null : [];
      if (t === 'matches') data = single ? mockMatch : [mockMatch];
      if (t === 'teams') data = [{ id: 'dddddddd-dddd-4ddd-8ddd-000000000001', name: 'Shivajinagar Strikers' }, { id: 'dddddddd-dddd-4ddd-8ddd-000000000002', name: 'Deccan Daredevils' }];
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
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug })) }));
jest.mock('../utils/singles', () => ({ ...jest.requireActual('../utils/singles'), pendingRankedOpponent: jest.fn(async () => ({ pending: false, opponentName: null })) }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async (_ids: string[], n: { title: string; body: string }) => { mockTitles.push({ title: n.title, body: n.body }); }) }));

// eslint-disable-next-line import/first
import { createEvent, fanoutMatchStart } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import * as matchNames from '../utils/matchNames';

const row = (m: string, extra: object = {}) => ({ id: m, created_by: ME, umpire_id: null, score_summary: { A: { runs: 45, wickets: 3, score: 45 }, B: { runs: 0, wickets: 0, score: 0 } }, sport_id: 'sp', status: 'live', is_ranked: false, tournament_id: null, voided_at: null, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, rules: null, ...extra });
const call = async (m: string, body: object) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), set: jest.fn(), on: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await createEvent({ userId: ME, params: { matchId: m }, query: {}, body, headers: { 'x-device-id': 'dev-1' }, get: () => 'dev-1', header: () => 'dev-1' } as never, r);
  return r;
};
const flush = () => new Promise((r) => setTimeout(r, 0));
const teamsReads = () => mockLog.filter((q) => q[0] === 'from:teams').length;
beforeEach(() => { mockLog = []; mockTitles.length = 0; mockSlug = 'cricket'; (matchNames as unknown as { forgetTeamNames?: () => void }).forgetTeamNames?.(); }); // L3 DC-4: names kept by team id

test('the start push names the teams', async () => {
  mockSlug = 'basketball'; mockMatch = row(id(1));
  await fanoutMatchStart(id(1), ME);
  expect(mockTitles[0]?.body).toBe('Shivajinagar Strikers vs Deccan Daredevils is under way — follow it live.');
});

test('a wicket push names the batting team — and the teams are read once for the match, not once a ball', async () => {
  mockMatch = row(id(2));
  const wicket = { event_type: 'wicket', payload: { team_side: 'A', wicket_type: 'bowled', batsman_name: 'Ravi', batter_runs: 12 } };
  expect((await call(id(2), wicket)).statusCode).toBe(200);
  await call(id(2), wicket);
  await call(id(2), wicket);
  await flush();
  const pushes = mockTitles.filter((t) => t.title === 'Wicket!');
  expect(pushes).toHaveLength(3);
  for (const p of pushes) expect(p.body).toBe('Ravi out for 12 | Shivajinagar Strikers 45/3');
  expect(teamsReads()).toBe(1);
});

test('a goal push names the scoring team', async () => {
  mockSlug = 'football'; mockMatch = row(id(3), { score_summary: { A: { score: 1 }, B: { score: 0 } } });
  const g = await call(id(3), { event_type: 'score', payload: { team_side: 'A', kind: 'goal', points: 1 } }); expect([g.statusCode, g.body?.error]).toEqual([200, undefined]);
  await flush();
  expect(mockTitles.map((t) => `${t.title} ${t.body}`).join('\n')).toContain('Shivajinagar Strikers');
  expect(mockTitles.map((t) => `${t.title} ${t.body}`).join('\n')).not.toMatch(/Team A|Team B/);
});

test('basketball\'s quarter push names the teams', async () => {
  mockSlug = 'basketball'; mockMatch = row(id(4), { score_summary: { A: { score: 20 }, B: { score: 18 } } });
  expect((await call(id(4), { event_type: 'period_change', payload: { period: 2 } })).statusCode).toBe(200);
  await flush();
  const q = mockTitles.map((t) => `${t.title} | ${t.body}`).join('\n');
  expect(q).toContain('Shivajinagar Strikers');
  expect(q).not.toMatch(/Team A|Team B/);
});

test('typed names: nothing read', async () => {
  mockMatch = row(id(5), { team_a_id: null, team_b_id: null, team_a_name: 'Camp XI', team_b_name: 'Hill Boys' });
  await call(id(5), { event_type: 'wicket', payload: { team_side: 'B', wicket_type: 'bowled', batsman_name: 'Ravi', batter_runs: 0 } });
  await flush();
  expect(mockTitles.find((t) => t.title === 'Wicket!')?.body).toBe('Ravi out for 0 | Hill Boys 0/0');
  expect(teamsReads()).toBe(0);
});
