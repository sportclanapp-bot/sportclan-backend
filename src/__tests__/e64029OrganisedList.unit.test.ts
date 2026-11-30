/**
 * E64-029 (E2E cricket 64, 29 Nov 2026) · Rohan ran a 64-team cup, but his profile showed nothing of it; the event
 * was findable only under his own "Mine". GET /tournaments?organiser=<id> lists what a person organises (made or
 * co-organises), for the "Organised" card on their profile — hidden like their profile when blocked.
 */
type Q = string[];
const mockLog: Q[] = [];
let mockOrgs: unknown[] = [];
let mockHidden = false;
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    const q: string[] = [`from:${t}`]; mockLog.push(q);
    const chain: any = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'not', 'or', 'order', 'range', 'limit', 'gte', 'lte', 'ilike', 'maybeSingle']) chain[m] = jest.fn((...a: unknown[]) => { q.push(`${m}:${JSON.stringify(a)}`); return chain; });
    chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: t === 'tournament_organisers' ? mockOrgs : [], error: null, count: 0 }));
    return chain;
  };
  return { supabase: { from: jest.fn(start), rpc: jest.fn(async () => ({ data: [], error: null })) } };
});
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), targetUserHidden: jest.fn(async () => mockHidden) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => true), excludeTest: (q: any) => q.eq('is_test', false) }));
// eslint-disable-next-line import/first
import { listTournaments } from '../controllers/tournaments.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const ROHAN = '33333333-3333-4333-8333-333333333333';
const T2 = '22222222-2222-4222-8222-222222222222';
const call = async (query: Record<string, string>) => {
  mockLog.length = 0;
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await listTournaments({ userId: ME, query: { limit: '20', ...query }, headers: { 'x-client-features': 'events' }, get: () => 'events', header: () => 'events' } as never, r);
  return r;
};
const tq = () => mockLog.filter((q) => q[0] === 'from:tournaments');

beforeEach(() => { mockOrgs = []; mockHidden = false; });

test('someone’s organised tournaments: made OR co-organised (and their events)', async () => {
  mockOrgs = [{ tournament_id: T2 }];
  const r = await call({ organiser: ROHAN });
  expect(r.statusCode).toBe(200);
  expect(r.body.organiser).toBe(ROHAN); // the app trusts the list only when its server says whose it is
  // E64 decisions D-29.6: made (created_by), and the co-organised ids in chunks (by id and by parent) — never in one .or() URL.
  expect(tq().flatMap((q) => q.filter((c) => c.startsWith('or:')))).toEqual([]);
  expect(tq().some((q) => q.includes(`eq:["created_by","${ROHAN}"]`))).toBe(true);
  expect(tq().some((q) => q.includes(`in:["id",["${T2}"]]`))).toBe(true);
  expect(tq().some((q) => q.includes(`in:["parent_id",["${T2}"]]`))).toBe(false); // L3 DC-9: an events-aware app lists top-level ones only — no by-parent read
  const orgQ = mockLog.find((q) => q[0] === 'from:tournament_organisers')!;
  expect(orgQ).toContain(`eq:["user_id","${ROHAN}"]`);
  expect(orgQ.some((c) => c.startsWith('range:'))).toBe(true); // paged
});
test('none co-organised: made only; test tournaments stay hidden from a viewer', async () => {
  await call({ organiser: ROHAN });
  expect(tq().some((q) => q.includes(`eq:["created_by","${ROHAN}"]`))).toBe(true);
  expect(tq().some((q) => q.includes('eq:["is_test",false]'))).toBe(true);
});
test('blocked either way, or deleted: an empty list', async () => {
  mockHidden = true;
  const r = await call({ organiser: ROHAN });
  expect(r.body.tournaments).toEqual([]);
  expect(tq().length).toBe(0);
});
test('a bad id → 400', async () => {
  expect((await call({ organiser: 'nope' })).statusCode).toBe(400);
});
test('Mine still works as before', async () => {
  mockOrgs = [{ tournament_id: T2 }];
  await call({ mine: '1' });
  expect(tq().flatMap((q) => q.filter((c) => c.startsWith('or:')))).toEqual([]); // D-29.6
  expect(tq().some((q) => q.includes(`eq:["created_by","${ME}"]`))).toBe(true);
  expect(tq().some((q) => q.includes(`in:["id",["${T2}"]]`))).toBe(true);
});
