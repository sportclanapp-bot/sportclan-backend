/**
 * Phase 5 security, re-audit round 8 N5 — the date-of-birth test gaps the round-8 auditor's surviving mutants showed:
 *  - N3-x: the admin row's history counted `withdrawn` from cancelled requests only — untested against declined ones;
 *  - N4-y: an adult → minor request ("approving puts the parent-approval limits on") — crosses_18 the other way —
 *    untested.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { adminListDobRequests } from '../controllers/dobChange.controller';

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; const AD = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
const yearsAgo = (n: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - n); d.setUTCMonth(0, 1); return d.toISOString().slice(0, 10); };
const call = async (fn: any, query: Record<string, string>) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: ADMIN, headers: {}, body: {}, params: {}, query } as any, r); return r;
};

test('N3-x: withdrawn counts the person\'s own withdrawals only — declined ones are counted as declined', async () => {
  db = fakeDb({
    users: [{ id: P, name: 'P', username: 'p', created_at: '2026-01-01T00:00:00Z' }],
    parental_consents: [],
    dob_change_requests: [
      { id: 'r0', user_id: P, current_dob: yearsAgo(30), requested_dob: yearsAgo(31), status: 'pending', created_at: '2026-12-10T00:00:00Z' },
      { id: 'r1', user_id: P, current_dob: yearsAgo(30), requested_dob: yearsAgo(32), status: 'declined', created_at: '2026-11-01T00:00:00Z', decided_at: '2026-11-02T00:00:00Z' },
      { id: 'r2', user_id: P, current_dob: yearsAgo(30), requested_dob: yearsAgo(33), status: 'declined', created_at: '2026-11-03T00:00:00Z', decided_at: '2026-11-04T00:00:00Z' },
      { id: 'r3', user_id: P, current_dob: yearsAgo(30), requested_dob: yearsAgo(34), status: 'cancelled', created_at: '2026-11-05T00:00:00Z', decided_at: '2026-11-05T01:00:00Z' },
    ],
  });
  const r = await call(adminListDobRequests, { status: 'pending' });
  expect(r.body.requests[0].history).toMatchObject({ approved: 0, declined: 2, withdrawn: 1, waiting: 0, last_decided_at: '2026-11-04T00:00:00Z' });
});

test('N4-y: an adult → under-18 request is flagged too (approving puts the parent-approval limits on)', async () => {
  db = fakeDb({
    users: [{ id: AD, name: 'A', username: 'a', created_at: '2026-01-01T00:00:00Z' }],
    parental_consents: [],
    dob_change_requests: [{ id: 'r9', user_id: AD, current_dob: yearsAgo(30), requested_dob: yearsAgo(15), status: 'pending', created_at: '2026-12-10T00:00:00Z' }],
  });
  const r = await call(adminListDobRequests, { status: 'pending' });
  expect(r.body.requests[0].flags).toEqual({ under_18_now: false, under_18_after: true, crosses_18: true, parent_approval: 'none' });
});
