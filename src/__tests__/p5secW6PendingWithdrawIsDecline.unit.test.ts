/**
 * Phase 5 security SEC-W-6 (S-19; Dipak 12 Dec 2026): PD-5 — whoever held the number a child typed could lock the
 * child's account for good while the request was only PENDING ("withdraw" → withdrawn → signed out, PARENT_WITHDREW,
 * and the child could never ask anyone else). On a pending request "withdraw" is now a decline: logged, the child is
 * told, stays signed in (still limited) and can name another number. Withdrawing an APPROVED account still locks it.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { indiaToday, clearConsentCache, refuseLimitedMinor } from '../utils/parentalConsent';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/reauth', () => ({ reauthRefusal: jest.fn(async () => null) }));
const notified: Array<{ userId: string; type: string }> = [];
jest.mock('../utils/notify', () => ({
  notifyUser: jest.fn(async (a: { userId: string; type: string }) => { notified.push(a); }),
  notifyUnlessBlocked: jest.fn(async (_x: string, a: { userId: string; type: string }) => { notified.push(a); }),
}));
const revoked: string[] = [];
jest.mock('../utils/sessionRevocation', () => ({ revokeSessionsNow: jest.fn(async (u: string) => { revoked.push(u); return 0; }) }));
// eslint-disable-next-line import/first
import { withdrawChild, requestParentApproval, getMyParentalState } from '../controllers/parentalConsent.controller';

const CHILD = '11111111-1111-4111-8111-000000000001';
const HOLDER = '11111111-1111-4111-8111-000000000002';
const yearsAgo = (n: number) => `${Number(indiaToday().slice(0, 4)) - n}${indiaToday().slice(4)}`;
const seed = (status: string) => {
  db = fakeDb({
    users: [
      { id: CHILD, name: 'Kiran', phone: '+919811111111', dob: yearsAgo(14), created_at: '2025-01-01T00:00:00Z' },
      { id: HOLDER, name: 'Holder', phone: '+919822222222', dob: yearsAgo(40), created_at: '2025-01-01T00:00:00Z' },
    ],
    parental_consents: [{ child_id: CHILD, parent_phone: '+919822222222', parent_id: null, status, requested_at: '2026-12-10T00:00:00Z' }],
    parental_consent_events: [],
    refresh_tokens: [{ id: 'rt1', user_id: CHILD }],
  });
};
const call = async (fn: (req: any, res: any) => unknown, userId: string, body: unknown = {}, params: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await fn({ userId, body, params, headers: {} }, r);
  return r;
};
beforeEach(() => { clearConsentCache(); notified.length = 0; revoked.length = 0; process.env.PARENT_APPROVAL_ENFORCED = 'on'; });
afterAll(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });

test('a pending request "withdrawn" is a decline: logged, the child told, NOT signed out, not locked', async () => {
  seed('pending');
  const r = await call(withdrawChild, HOLDER, {}, { childId: CHILD });
  expect(r.statusCode).toBe(200);
  expect(r.body.status).toBe('declined');
  expect(db.t('parental_consents')[0]).toEqual(expect.objectContaining({ status: 'declined', declined_at: expect.any(String) }));
  expect(db.t('parental_consent_events')).toEqual([expect.objectContaining({ action: 'declined', parent_id: HOLDER })]);
  expect(notified).toEqual([expect.objectContaining({ userId: CHILD, type: 'parent_approval_declined' })]);
  expect(revoked).toEqual([]);
  expect(db.t('refresh_tokens')).toHaveLength(1);
  // still limited, but with the "ask someone else" words — not PARENT_WITHDREW
  const out: any = { statusCode: 200, body: null, status(c: number) { out.statusCode = c; return out; }, json(b: unknown) { out.body = b; return out; } };
  await refuseLimitedMinor({ userId: CHILD } as any, out, () => undefined);
  expect(out.body.code).toBe('PARENT_APPROVAL_NEEDED');
  expect(out.body.error).toMatch(/declined/);
  expect((await call(getMyParentalState, CHILD)).body).toEqual(expect.objectContaining({ status: 'declined', declined_at: expect.any(String) }));
});

test('after a decline the child names another number (pending again); the same number is refused', async () => {
  seed('declined');
  expect((await call(requestParentApproval, CHILD, { parent_phone: '9822222222' })).body.code).toBe('PARENT_DECLINED');
  const r = await call(requestParentApproval, CHILD, { parent_phone: '9833333333' });
  expect(r.statusCode).toBe(200);
  expect(db.t('parental_consents')[0]).toEqual(expect.objectContaining({ status: 'pending', parent_phone: '+919833333333', declined_at: null }));
});

test('withdrawing an APPROVED account still locks it (signed out)', async () => {
  seed('approved');
  const r = await call(withdrawChild, HOLDER, {}, { childId: CHILD });
  expect(r.body.status).toBe('withdrawn');
  expect(revoked).toEqual([CHILD]);
});
