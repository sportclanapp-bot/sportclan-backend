/**
 * E64 decisions · L3 DC-9: for an events-aware app the organised list is top-level tournaments only
 * (parent_id is null), so the by-parent reads of the co-organised ids could never match — one wasted read per
 * 150 ids on every page. They're skipped for that app; an older app (events listed one by one) still reads them.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
const seen: string[] = [];
jest.mock('../utils/supabase', () => ({
  get supabase() {
    return { from: (t: string) => { const q = db.client.from(t); const inn = q.in; q.in = (c: string, v: unknown[]) => { seen.push(`${t}:${c}`); return inn(c, v); }; return q; }, rpc: db.client.rpc };
  },
}));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), targetUserHidden: jest.fn(async () => false) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { listTournaments } from '../controllers/tournaments.controller';

const ME = '11111111-1111-4111-8111-111111111111'; const ROHAN = '33333333-3333-4333-8333-333333333333';
const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'; const E1 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
beforeEach(() => {
  seen.length = 0;
  db = fakeDb({
    tournaments: [
      { id: P, created_by: 'x', status: 'live', is_parent: true, parent_id: null, created_at: '2026-01-01', is_test_seed: false },
      { id: E1, created_by: 'x', status: 'live', is_parent: false, parent_id: P, created_at: '2026-01-02', is_test_seed: false },
    ],
    tournament_organisers: [{ id: 'o1', tournament_id: P, user_id: ROHAN }], teams: [],
  });
});
const call = async (events: boolean) => {
  const r: any = { statusCode: 200, setHeader: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
  await listTournaments({ userId: ME, query: { organiser: ROHAN, limit: '20' }, headers: events ? { 'x-client-features': 'events' } : {} } as never, r);
  return r;
};

test('an events-aware app: the tournament made of events, and no by-parent read', async () => {
  const r = await call(true);
  expect(r.body.tournaments.map((t: any) => t.id)).toEqual([P]);
  // one by-parent read only: the page's events summary (attachEventSummaries), not the organised list's
  expect(seen.filter((s) => s === 'tournaments:parent_id')).toHaveLength(1);
});
test('an older app: its events, read by parent as before', async () => {
  const r = await call(false);
  expect(r.body.tournaments.map((t: any) => t.id)).toEqual([E1]);
  expect(seen).toContain('tournaments:parent_id');
});
