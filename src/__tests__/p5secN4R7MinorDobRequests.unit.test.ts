/**
 * Phase 5 security, re-audit round 7 N4 (14 Dec 2026): minors and the date-of-birth request flow.
 *  - The admin row didn't flag a change crossing 18, nor the parent approval's state: an approval lifted the PD-5
 *    limits silently. Each row now carries flags { under_18_now, under_18_after, crosses_18, parent_approval }.
 *  - A minor's profile save answered 403 "Ask support if it's wrong" although a request route exists — it points to
 *    Request change now. And inside their first 7 days the request was refused as "still free" (409 DOB_EDIT_FREE)
 *    while the save was refused as a minor: no way at all. A minor the limits lock can request (editable: false).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { updateMe } from '../controllers/users.controller';
// eslint-disable-next-line import/first
import { getMyDobRequest, requestDobChange, adminListDobRequests } from '../controllers/dobChange.controller';
// eslint-disable-next-line import/first
import { clearConsentCache } from '../utils/parentalConsent';

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; const ADULT = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; const TEEN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004';
const DAY = 86_400_000;
const joined = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();
const yearsAgo = (n: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - n); d.setUTCMonth(0, 1); return d.toISOString().slice(0, 10); };
const call = async (fn: any, userId: string, body: Record<string, unknown> = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, headers: {}, body, params, query } as any, r);
  return r;
};
const ENV = process.env.PARENT_APPROVAL_ENFORCED;
afterEach(() => { if (ENV === undefined) delete process.env.PARENT_APPROVAL_ENFORCED; else process.env.PARENT_APPROVAL_ENFORCED = ENV; clearConsentCache(); });

test('the admin row flags a change crossing 18 and the parent approval\'s state; an adult\'s change has none', async () => {
  db = fakeDb({
    users: [KID, ADULT, TEEN].map((id) => ({ id, name: id.slice(-1), username: id.slice(-4), created_at: joined(90) })),
    parental_consents: [{ child_id: KID, status: 'pending' }, { child_id: TEEN, status: 'approved' }],
    dob_change_requests: [
      { id: 'r1', user_id: KID, current_dob: yearsAgo(16), requested_dob: yearsAgo(30), status: 'pending', created_at: '2026-12-01T00:00:00Z' },
      { id: 'r2', user_id: ADULT, current_dob: yearsAgo(40), requested_dob: yearsAgo(41), status: 'pending', created_at: '2026-12-02T00:00:00Z' },
      { id: 'r3', user_id: TEEN, current_dob: yearsAgo(15), requested_dob: yearsAgo(16), status: 'pending', created_at: '2026-12-03T00:00:00Z' },
    ],
  });
  const r = await call(adminListDobRequests, ADMIN, {}, {}, { status: 'pending' });
  const flags = (u: string) => r.body.requests.find((x: any) => x.user_id === u).flags;
  expect(flags(KID)).toEqual({ under_18_now: true, under_18_after: false, crosses_18: true, parent_approval: 'pending' });
  expect(flags(ADULT)).toEqual({ under_18_now: false, under_18_after: false, crosses_18: false, parent_approval: null });
  expect(flags(TEEN)).toEqual({ under_18_now: true, under_18_after: true, crosses_18: false, parent_approval: 'approved' });
});

test('a minor the limits lock, inside their first 7 days: the save points to Request change, and a request goes through', async () => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  db = fakeDb({ users: [{ id: KID, name: 'Kid', username: 'kid', dob: yearsAgo(15), show_dob: false, created_at: joined(2), deleted_at: null }], dob_change_requests: [], parental_consents: [] });
  const save = await call(updateMe, KID, { dob: yearsAgo(14) });
  expect(save.statusCode).toBe(403);
  expect(save.body.code).toBe('DOB_LOCKED_MINOR');
  expect(save.body.error).toMatch(/Request change/);
  expect(save.body.error).not.toMatch(/support/i);
  const mine = await call(getMyDobRequest, KID);
  expect(mine.body.editable).toBe(false);
  const rq = await call(requestDobChange, KID, { dob: yearsAgo(14) });
  expect(rq.statusCode).toBe(200);
  expect(rq.body.pending.requested_dob).toBe(yearsAgo(14));
});

test('kept: an adult inside the first 7 days still changes it on Edit profile (a request is refused as free)', async () => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  db = fakeDb({ users: [{ id: ADULT, name: 'A', username: 'a', dob: yearsAgo(30), show_dob: false, created_at: joined(2), deleted_at: null }], dob_change_requests: [] });
  expect((await call(getMyDobRequest, ADULT)).body.editable).toBe(true);
  expect((await call(requestDobChange, ADULT, { dob: yearsAgo(31) })).body.code).toBe('DOB_EDIT_FREE');
});
