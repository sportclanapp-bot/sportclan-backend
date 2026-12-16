/**
 * CH-020 (a) (Dipak, 16 Dec 2026) · "I check each round first": round 1 too waits on the Pairings desk. The draw writes
 * no match rows for it (so no player, follower, public read, notification or export sees a pairing) — only a draft of
 * round 1 in the settings, paired = 0 — until the organiser or an arbiter taps Publish. Without the check the draw is as
 * before (round 1 written at once). A draft round 1 is never "a stuck draw" to draw again.
 */
let mockSportSlug = 'chess';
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
const mockDesk = jest.fn(async () => ['me', 'arbiter']);
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: jest.fn(async () => true),
  swissDeskPeople: (...a: unknown[]) => (mockDesk as any)(...a),
  logAdminAction: jest.fn(),
}));
jest.mock('../utils/teamVisibility', () => ({ ...jest.requireActual('../utils/teamVisibility'), isTeamDisbanded: jest.fn(async () => false) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/testContent', () => ({ hideTestFor: jest.fn(async () => false), excludeTest: (q: unknown) => q, testUserIdSet: jest.fn(async () => new Set()) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSportSlug })) }));
const mockNotify = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({
  notifyUser: jest.fn(), notifyUsers: (...a: unknown[]) => mockNotify(...a), notifyUnlessBlocked: jest.fn(), sendPushToUsers: jest.fn(), allowedRecipients: jest.fn(async () => []),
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
const matchInserts = () => mockLog.filter((q) => q[0] === 'from:matches' && has(q, 'insert:'));

// eslint-disable-next-line import/first
import { generateFixtures } from '../controllers/tournaments.controller';

const setup = (players: number, rounds: number, swiss: Record<string, unknown>, opts: { claimed?: boolean; matchCount?: number } = {}) => {
  mockLog = []; mockNotify.mockClear(); mockSportSlug = 'chess';
  mockNext = (q) => {
    if (q[0] === 'from:tournaments' && has(q, 'update:') && has(q, 'eq:["fixtures_generated",false]')) return { data: opts.claimed ? [] : [{ id: T }] };
    // SC-128's stuck-draw recovery (flag set, 0 matches, an old timestamp) would win here
    if (q[0] === 'from:tournaments' && has(q, 'update:')) return { data: [{ id: T }] };
    if (q[0] === 'from:tournaments') return { data: { id: T, status: 'upcoming', sport_id: 'sp', format: 'swiss', start_date: '2026-10-05', settings: { v: 1, swiss: { rounds, ...swiss } } } };
    if (q[0] === 'from:tournament_entries' && has(q, 'select:')) return { data: Array.from({ length: players }, (_, i) => ({ id: `e${i}`, team_id: `p${i + 1}`, entered_at: `2026-10-01T0${i}:00`, team: { id: `p${i + 1}`, name: `P${i + 1}` } })) };
    if (q[0] === 'from:matches' && has(q, 'insert:')) return { data: [{ id: 'm1' }] };
    if (q[0] === 'from:matches' && has(q, 'select:')) return { data: [], count: opts.matchCount ?? 0 };
    return { data: [] };
  };
};

test('CH-020 (a): a checked Swiss — the draw writes no round-1 match, round 1 waits as a draft (paired 0)', async () => {
  setup(6, 5, { check: true });
  const r = await run(generateFixtures, {});
  expect(r.statusCode).toBe(200);
  expect(r.body).toMatchObject({ success: true, matchesCreated: 0, waiting_round: 1 });
  expect(matchInserts()).toHaveLength(0); // nothing anyone can read as a pairing
  const sw = written('tournaments', 'update').find((u) => u.settings?.swiss)?.settings.swiss;
  expect(sw).toMatchObject({ rounds: 5, check: true, paired: 0 });
  expect(sw.tpn).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
  // FIDE's round 1: top half v bottom half (1 v 4, 2 v 5, 3 v 6), colours alternating down the boards
  expect(sw.draft.round).toBe(1);
  expect(sw.draft.pairs.map((p: { white: string; black: string }) => [p.white, p.black].sort().join('-'))).toEqual(['p1-p4', 'p2-p5', 'p3-p6']);
  expect(sw.draft.bye).toBeNull();
});

test('CH-020 (a): an odd checked field — the round-1 bye waits in the draft too (no bye row written)', async () => {
  setup(5, 4, { check: true });
  const r = await run(generateFixtures, {});
  expect(r.statusCode).toBe(200);
  expect(matchInserts()).toHaveLength(0);
  expect(written('tournaments', 'update').find((u) => u.settings?.swiss)?.settings.swiss.draft).toMatchObject({ round: 1, bye: 'p5' });
});

test('CH-020 (a): the other desk people (not the one who drew) hear round 1 is ready to check; no player is told anything', async () => {
  setup(6, 5, { check: true });
  await run(generateFixtures, {});
  expect(mockNotify).toHaveBeenCalledTimes(1);
  expect(mockNotify.mock.calls[0]![0]).toEqual(['arbiter']);
  expect(mockNotify.mock.calls[0]![1]).toMatchObject({ title: 'Round 1 pairings are ready' });
});

test('control: without the check round 1 is written at the draw, as before (paired 1, no draft)', async () => {
  setup(6, 5, {});
  const r = await run(generateFixtures, {});
  expect(r.statusCode).toBe(200);
  expect(r.body.waiting_round).toBeUndefined();
  const rows = matchInserts().flatMap((q) => JSON.parse(q.find((c) => c.startsWith('insert:'))!.slice(7)));
  expect(rows.filter((x: any) => x.round === 1 && x.team_b_id)).toHaveLength(3);
  const sw = written('tournaments', 'update').find((u) => u.settings?.swiss)?.settings.swiss;
  expect(sw).toMatchObject({ paired: 1 });
  expect(sw.draft).toBeUndefined();
});

test('CH-020 (a): a drawn, unpublished round 1 (flag set, 0 matches) is not a "stuck draw" drawn again', async () => {
  setup(6, 5, { check: true, paired: 0, draft: { round: 1, pairs: [{ white: 'p1', black: 'p4' }], bye: null } }, { claimed: true, matchCount: 0 });
  const r = await run(generateFixtures, {});
  expect(r.statusCode).toBe(409);
  expect(matchInserts()).toHaveLength(0);
  expect(written('tournaments', 'update').some((u) => u.settings)).toBe(false);
});
