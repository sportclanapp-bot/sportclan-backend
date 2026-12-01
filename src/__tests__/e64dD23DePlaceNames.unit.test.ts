/**
 * E64 decisions D-23 (G2-002, Dipak 30 Nov 2026): groups → a DOUBLE-elimination knockout names its places at the
 * draw (Winner A v Runner-up B …), as groups → single elimination does (N-R7-149); it read TBD v TBD (tournament
 * rows 12 and 31 of the pair tests). Same query-log harness as nR7S171DeMainFinalStage.
 */
let mockSportSlug = 'cricket';
type Q = string[];
let mockLog: Q[] = [];
let mockNext: (q: Q) => { data?: unknown; error?: unknown; count?: number } = () => ({ data: null, error: null });
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    const q: string[] = [`from:${t}`];
    mockLog.push(q);
    const chain: any = {};
    for (const m of ['select', 'in', 'not', 'eq', 'neq', 'is', 'limit', 'maybeSingle', 'single', 'update', 'delete', 'order', 'or', 'ilike', 'range', 'gte', 'gt', 'lt', 'upsert']) {
      chain[m] = jest.fn((...a: unknown[]) => { q.push(`${m}:${JSON.stringify(a)}`); return chain; });
    }
    chain.insert = jest.fn((row: unknown) => { q.push(`insert:${JSON.stringify(row)}`); return chain; });
    chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      try { return Promise.resolve(ok({ data: null, error: null, ...mockNext(q) })); } catch (e) { return bad ? bad(e) : Promise.reject(e); }
    };
    return chain;
  };
  return { supabase: { from: jest.fn(start), rpc: jest.fn(async () => ({ data: null, error: null })) } };
});
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: jest.fn(async () => true),
  logAdminAction: jest.fn(),
}));
jest.mock('../utils/teamVisibility', () => ({ ...jest.requireActual('../utils/teamVisibility'), isTeamDisbanded: jest.fn(async () => false) }));
let mockCanOpenChat = false;
jest.mock('../utils/tournamentChat', () => ({
  syncTournamentChatMembers: jest.fn(async () => undefined),
  syncAfterSuccess: jest.fn(),
  canOpenTournamentChat: jest.fn(async () => mockCanOpenChat),
}));
jest.mock('../utils/testContent', () => ({ hideTestFor: jest.fn(async () => false), excludeTest: (q: unknown) => q, testUserIdSet: jest.fn(async () => new Set()) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => null) }));
jest.mock('../utils/sportId', () => ({ resolveSportId: jest.fn(async () => undefined) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSportSlug })) }));
jest.mock('../utils/notify', () => ({
  notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn(), sendPushToUsers: jest.fn(), allowedRecipients: jest.fn(async () => []),
  matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []),
}));
const T = '22222222-2222-4222-8222-222222222222';
const has = (q: Q, s: string) => q.some((c) => c.startsWith(s));
const run = async (fn: any, req: object) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: 'me', params: { id: T }, query: {}, body: {}, ...req } as any, r);
  return r;
};
const written = (table: string, op: 'insert' | 'update') => mockLog.filter((q) => q[0] === `from:${table}` && has(q, `${op}:`)).map((q) => { const v = JSON.parse(q.find((c) => c.startsWith(`${op}:`))!.slice(op.length + 1)); return op === 'update' ? v[0] : v; });

// eslint-disable-next-line import/first
import { generateFixtures } from '../controllers/tournaments.controller';

const setup = (sport: string, teams: number, settings: unknown, extra: object = {}) => {
  mockLog = [];
  mockSportSlug = sport;
  mockNext = (q) => {
    if (q[0] === 'from:tournaments' && has(q, 'update:')) return { data: [{ id: T }] };
    if (q[0] === 'from:tournaments') return { data: { id: T, status: 'upcoming', sport_id: 'sp', format: 'groups_knockout', num_groups: 2, group_size: 4, qualifiers_per_group: 2, start_date: '2026-10-05', end_date: '2026-10-08', daily_start_time: '09:00', daily_end_time: '20:00', match_duration_minutes: 60, buffer_minutes: 0, ground_count: 4, settings, ...extra } };
    if (q[0] === 'from:tournament_entries' && has(q, 'select:')) return { data: Array.from({ length: teams }, (_, i) => ({ id: `e${i}`, team_id: `t${i}`, entered_at: `2026-10-01T0${i}:00`, team: { id: `t${i}`, name: `T${i}` } })) };
    // the knockout's first round (main draw, no group), read back to name its places
    if (q[0] === 'from:matches' && has(q, 'select:') && q.includes('is:["bracket",null]') && q.includes('eq:["round",1]')) return { data: [{ id: 'k0', match_no: 0 }, { id: 'k1', match_no: 1 }] };
    if (q[0] === 'from:matches' && has(q, 'insert:')) {
      const ins = JSON.parse(q.find((c) => c.startsWith('insert:'))!.slice(7));
      return { data: (Array.isArray(ins) ? ins : [ins]).map((r: any, i: number) => ({ id: `m${r.round}-${r.match_no}-${i}`, match_no: r.match_no })) };
    }
    return { data: [] };
  };
};
const inserted = () => mockLog.filter((q) => q[0] === 'from:matches' && has(q, 'insert:')).flatMap((q) => { const v = JSON.parse(q.find((c) => c.startsWith('insert:'))!.slice(7)); return Array.isArray(v) ? v : [v]; });



/** The names written onto the knockout's first round (k0, k1), in match order. */
const named = () => ['k0', 'k1'].map((id) => {
  const q = mockLog.find((x) => x[0] === 'from:matches' && has(x, 'update:') && x.includes(`eq:${JSON.stringify(['id', id])}`));
  if (!q) return null;
  const v = JSON.parse(q.find((c) => c.startsWith('update:'))!.slice(7))[0];
  return `${v.team_a_name} v ${v.team_b_name}`;
});

test('groups (2 × 4, top 2) → double elimination: round 1 reads Winner A v Runner-up B, Winner B v Runner-up A', async () => {
  setup('cricket', 8, { v: 1, doubleElim: true });
  expect((await run(generateFixtures, {})).statusCode).toBe(200);
  expect(named()).toEqual(['Winner A v Runner-up B', 'Winner B v Runner-up A']);
});

test('the same draw as single elimination (unchanged)', async () => {
  setup('cricket', 8, { v: 1 });
  expect((await run(generateFixtures, {})).statusCode).toBe(200);
  expect(named()).toEqual(['Winner A v Runner-up B', 'Winner B v Runner-up A']);
});

test('double elimination with best next-placed filling the open places: they read Best next-placed', async () => {
  setup('cricket', 9, { v: 1, doubleElim: true, bestThirds: true }, { num_groups: 3, group_size: 3, qualifiers_per_group: 1 });
  expect((await run(generateFixtures, {})).statusCode).toBe(200);
  const r1 = named();
  expect(r1.every((x) => x != null && !x.includes('TBD'))).toBe(true);
  expect(r1.join(' | ').match(/Best next-placed/g)?.length).toBe(1);
});
