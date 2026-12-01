/**
 * E64 decisions D-29.6 (L3 G7 F-029-1): GET /tournaments?organiser=<id> (the profile's ORGANISED card; "Mine")
 * read the co-organiser rows in one request (PostgREST stops at 1,000) and put every id into one
 * `.or(id.in.(…),parent_id.in.(…))` URL (too long long before that). The rows are read paged now, the ids
 * in chunks, and the list is ordered and paged as before: "All" in status buckets (live, upcoming soonest
 * first, completed, cancelled), a status newest made first, with the same total.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
const seen: Array<{ table: string; op: string; n?: number; arg?: string }> = [];
/** The fake database, watching each `.in()` list's length and any `.or()`. */
const watched = () => ({
  from: (name: string) => {
    const q = db.client.from(name);
    const inn = q.in; const or = q.or;
    q.in = (c: string, vs: unknown[]) => { seen.push({ table: name, op: 'in', n: vs.length }); inn(c, vs); return q; };
    q.or = (e: string) => { seen.push({ table: name, op: 'or', arg: e }); or(e); return q; };
    return q;
  },
  rpc: db.client.rpc,
});
let client: any = watched();
jest.mock('../utils/supabase', () => ({ get supabase() { return client; } }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), targetUserHidden: jest.fn(async () => false) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { listTournaments } from '../controllers/tournaments.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const ROHAN = '33333333-3333-4333-8333-333333333333';
const SOMEONE = '44444444-4444-4444-8444-444444444444';
const tid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const STATUSES = ['live', 'upcoming', 'completed', 'cancelled'];
const day = (n: number) => `2026-${String(1 + (n % 12)).padStart(2, '0')}-${String(1 + (n % 28)).padStart(2, '0')}`;
const tour = (n: number, extra: object = {}) => ({
  id: tid(n), name: `Cup ${n}`, created_by: SOMEONE, status: STATUSES[n % 4], start_date: n % 17 === 0 ? null : day(n),
  created_at: `2026-01-01T00:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`,
  parent_id: null, is_parent: false, is_test_seed: false, ...extra,
});
const CO = 1200; // co-organised
function seed() {
  const ts = [
    ...Array.from({ length: CO }, (_, i) => tour(i + 1)),
    ...Array.from({ length: 5 }, (_, i) => tour(5000 + i, { created_by: ROHAN })), // made
    tour(6000, { is_parent: true, status: 'live' }), // a co-organised tournament made of events…
    tour(6001, { parent_id: tid(6000), status: 'live' }), tour(6002, { parent_id: tid(6000), status: 'live' }), // …its events
    tour(7000), // someone else's, not his
    tour(7001, { created_by: ROHAN, is_test_seed: true }), // a test one, hidden from a viewer
  ];
  db = fakeDb({
    tournaments: ts,
    tournament_organisers: [...Array.from({ length: CO }, (_, i) => ({ id: `o${String(i).padStart(6, '0')}`, tournament_id: tid(i + 1), user_id: ROHAN })), { id: 'o999999', tournament_id: tid(6000), user_id: ROHAN }],
    teams: [],
  }, { maxRows: 1000 });
  client = watched();
  seen.length = 0;
}
const call = async (query: Record<string, string>, events = true) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await listTournaments({ userId: ME, query, headers: events ? { 'x-client-features': 'events' } : {} } as never, r);
  return r;
};
const everyPage = async (query: Record<string, string>, events = true) => {
  const out: any[] = []; let total = -1;
  for (let off = 0; ; off += 100) {
    const r = await call({ ...query, limit: '100', offset: String(off) }, events);
    expect(r.statusCode).toBe(200);
    total = r.body.total; out.push(...r.body.tournaments);
    if (!r.body.has_more) break;
  }
  return { rows: out, total };
};
beforeEach(seed);

test('every tournament he made or co-organises — past 1,000 — each once, with the right total', async () => {
  const { rows, total } = await everyPage({ organiser: ROHAN });
  const ids = rows.map((r) => r.id);
  expect(total).toBe(CO + 5 + 1); // 1,200 co-organised + 5 made + the tournament made of events (grouped: its events inside it)
  expect(ids).toHaveLength(total);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toContain(tid(1200));
  expect(ids).not.toContain(tid(7000)); // someone else's
  expect(ids).not.toContain(tid(7001)); // a test tournament
});

test('"All" keeps its order: live, upcoming (soonest first, no date last), completed, cancelled', async () => {
  const { rows } = await everyPage({ organiser: ROHAN });
  const rank = rows.map((r) => STATUSES.indexOf(r.status));
  expect(rank).toEqual([...rank].sort((a, b) => a - b));
  const up = rows.filter((r) => r.status === 'upcoming').map((r) => r.start_date);
  const dated = up.filter((d) => d != null);
  expect(dated).toEqual([...dated].sort());
  expect(up.slice(dated.length).every((d) => d == null)).toBe(true);
  const done = rows.filter((r) => r.status === 'completed').map((r) => r.start_date).filter((d) => d != null);
  expect(done).toEqual([...done].sort().reverse());
});

test('a status: newest made first, every row', async () => {
  const { rows, total } = await everyPage({ organiser: ROHAN, status: 'completed' });
  expect(total).toBe(300 + rows.filter((r) => r.created_by === ROHAN).length);
  const made = rows.map((r) => r.created_at);
  expect(made).toEqual([...made].sort().reverse());
});

test('an older app (no events): the events of a co-organised tournament, not the tournament itself', async () => {
  const { rows } = await everyPage({ organiser: ROHAN }, false);
  const ids = rows.map((r) => r.id);
  expect(ids).toEqual(expect.arrayContaining([tid(6001), tid(6002)]));
  expect(ids).not.toContain(tid(6000));
});

test('no long id list in one request: every .in() is a short chunk, and no .or(id.in…)', async () => {
  await call({ organiser: ROHAN, limit: '20' });
  expect(seen.filter((s) => s.op === 'or')).toEqual([]);
  expect(Math.max(...seen.filter((s) => s.op === 'in').map((s) => s.n!))).toBeLessThanOrEqual(150);
});

test('Mine: the same list for the organiser himself (test ones included)', async () => {
  const r = await call({ mine: '1', limit: '100' });
  expect(r.body.total).toBe(0); // ME organises nothing
  const me = { ...{}, userId: ROHAN };
  const rr: any = { statusCode: 200, setHeader: jest.fn() }; rr.status = (c: number) => { rr.statusCode = c; return rr; }; rr.json = (b: unknown) => { rr.body = b; return rr; };
  await listTournaments({ ...me, query: { mine: '1', limit: '100' }, headers: { 'x-client-features': 'events' } } as never, rr);
  expect(rr.body.total).toBe(CO + 5 + 1 + 1); // + his test tournament
});
