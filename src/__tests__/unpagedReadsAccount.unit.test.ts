/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): the account reads. The fake database answers 1000 rows a
 * request, as PostgREST does; each test puts the deciding row past the 1000th. Test names carry the read's id (UR-nnn,
 * test-plan/phase5-security/UNPAGED_READS.md): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));

// eslint-disable-next-line import/first
import { purgeExpiredAccountsCore, getSessions, exportData } from '../controllers/account.controller';

const U = 'user-me';
type Opts = Parameters<typeof fakeDb>[1];
const db = (seed: Record<string, Array<Record<string, any>>>, opts: Opts = {}) => { mockDb = fakeDb(seed, { maxRows: 1000, ...opts }); return mockDb; };
const sessions = () => many(N, (i) => ({ id: uid('rt', i), user_id: U, revoked: false, token: `t${i}`, token_hash: `h${i}`, created_at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(4, '0')}Z` }));

test('UR-001 the purge scrubs all 1,100 accounts past their hold, not the first 1000', async () => {
  db({ users: many(N, (i) => ({ id: uid('u', i), deleted_at: '2020-01-01T00:00:00Z', purged_at: null })) });
  const out = await purgeExpiredAccountsCore();
  expect(out.purged).toBe(N);
  expect(mockDb.tables.users.filter((u) => u.purged_at == null)).toHaveLength(0);
});

test('UR-002 the sessions list counts all 1,100 live sign-ins', async () => {
  db({ refresh_tokens: sessions() });
  const res = mockRes();
  await getSessions(req(U), res);
  expect(res.body.total).toBe(N);
});

test('UR-003 the sessions list (older schema, no device columns) counts all 1,100 sign-ins', async () => {
  db({ refresh_tokens: sessions() }, { fail: (name, _op, x) => (name === 'refresh_tokens' && String(x.cols).includes('token_hash') ? { message: 'column refresh_tokens.token_hash does not exist' } : null) });
  const res = mockRes();
  await getSessions(req(U), res);
  expect(res.body.total).toBe(N);
});

test('UR-004 the data export pages in a stable order: 1,100 notifications, each once', async () => {
  db({ notifications: many(N, (i) => ({ id: uid('n', i), user_id: U, type: 't', title: 'x', body: 'y', read: false })), users: [{ id: U }] }, { unordered: true });
  const res = mockRes();
  await exportData(req(U), res);
  const ids = (JSON.parse(res.body).notifications as Array<{ id: string }>).map((n) => n.id);
  expect(ids).toHaveLength(N);
  expect(new Set(ids).size).toBe(N);
});
