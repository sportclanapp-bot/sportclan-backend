/**
 * Phase 5 security, re-audit round 7 N3 (14 Dec 2026): the admin's birth-date request row showed only "date now → date
 * asked". A person's tenth correction looked like their first — the cover a run of one-day "typo" approvals needed.
 * Now each row carries the person's past requests (approved, declined, withdrawn / replaced, any other waiting, and
 * when one was last decided), counted over every past request (paged — no cap).
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const A = id(3); const B = id(4); const ADMIN = id(99);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { adminListDobRequests } from '../controllers/dobChange.controller';

const run = async (fn: any, userId: string, query: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: {}, body: {}, query, headers: {} } as any, r); return r;
};
const req = (n: number, user: string, status: string, day: number | null) => ({ id: id(n), user_id: user, current_dob: '1980-01-01', requested_dob: '1980-01-02', status, note: null, created_at: `2026-11-${String(10 + n % 10).padStart(2, '0')}T00:00:00Z`, decided_at: day == null ? null : `2026-12-${String(day).padStart(2, '0')}T00:00:00Z` });

test('each waiting request shows the person\'s past requests: approved, declined, withdrawn, and when one was last decided', async () => {
  db = fakeDb({
    users: [{ id: A, name: 'Arun', username: 'arun', created_at: '2026-01-01T00:00:00Z' }, { id: B, name: 'Bina', username: 'bina', created_at: '2026-01-01T00:00:00Z' }],
    dob_change_requests: [
      req(1, A, 'approved', 2), req(2, A, 'approved', 5), req(3, A, 'declined', 7), req(4, A, 'cancelled', 8), req(5, A, 'pending', null),
      req(6, B, 'pending', null),
    ],
  });
  const r = await run(adminListDobRequests, ADMIN, { status: 'pending' });
  expect(r.statusCode).toBe(200);
  const by = (u: string) => r.body.requests.find((x: any) => x.user_id === u);
  // round 8 AD-DOB-COOLDOWN: the history also carries overrides and next_change_from (see p5secCooldownDob)
  expect(by(A).history).toMatchObject({ approved: 2, declined: 1, withdrawn: 1, waiting: 0, last_decided_at: '2026-12-07T00:00:00Z', overrides: 0 });
  expect(by(B).history).toEqual({ approved: 0, declined: 0, withdrawn: 0, waiting: 0, last_decided_at: null, overrides: 0, next_change_from: null });
});

test('every past request counts, past one page of the database (no cap)', async () => {
  const many = Array.from({ length: 1205 }, (_, i) => ({ ...req(1000 + i, A, 'approved', 3), id: `eeeeeeee-eeee-4eee-8eee-${String(i).padStart(12, '0')}` }));
  db = fakeDb({ users: [{ id: A, name: 'Arun', username: 'arun' }], dob_change_requests: [...many, req(5, A, 'pending', null)] }, { maxRows: 1000 });
  const r = await run(adminListDobRequests, ADMIN, { status: 'pending' });
  expect(r.body.requests[0].history.approved).toBe(1205);
});
