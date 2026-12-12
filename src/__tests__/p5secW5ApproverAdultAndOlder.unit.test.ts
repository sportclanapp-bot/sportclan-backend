/**
 * Phase 5 security SEC-W-5 (S-18; Dipak 12 Dec 2026): PD-5 — a child could approve themselves with a second account
 * on a number they control, and an approver with no date of birth passed. The approving account must now have a
 * date of birth on file showing 18+, and be older than the child's first request or at least 30 days old; its account
 * age is logged with the approval. (Whether that is "verifiable" enough is the lawyer's call — Dipak's checklist.)
 */
import { fakeDb } from './helpers/fakeSupabase';
import { indiaToday } from '../utils/parentalConsent';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/reauth', () => ({ reauthRefusal: jest.fn(async () => null) }));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined) }));
jest.mock('../utils/sessionRevocation', () => ({ revokeSessionsNow: jest.fn(async () => 0) }));
// eslint-disable-next-line import/first
import { approveChild, APPROVER_MIN_DAYS } from '../controllers/parentalConsent.controller';

const CHILD = '11111111-1111-4111-8111-000000000001';
const PARENT = '11111111-1111-4111-8111-000000000002';
const yearsAgo = (n: number) => `${Number(indiaToday().slice(0, 4)) - n}${indiaToday().slice(4)}`;
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
const ASKED = daysAgo(3);
const seed = (parent: { dob: string | null; created_at: string }) => {
  db = fakeDb({
    users: [
      { id: CHILD, name: 'Kiran', phone: '+919811111111', dob: yearsAgo(14), created_at: daysAgo(400) },
      { id: PARENT, name: 'Second', phone: '+919822222222', ...parent },
    ],
    parental_consents: [{ child_id: CHILD, parent_phone: '+919822222222', parent_id: null, status: 'pending', requested_at: daysAgo(1) }],
    parental_consent_events: [{ child_id: CHILD, parent_phone: '+919822222222', action: 'requested', created_at: ASKED }],
  });
};
const approve = async () => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await approveChild({ userId: PARENT, params: { childId: CHILD }, headers: {}, body: { adult: true, guardian: true, consent_version: 'draft-0', reauth_code: '123456' } } as any, r);
  return r;
};
const status = () => db.t('parental_consents')[0]!.status;

test('no date of birth on the approving account: refused (it used to pass)', async () => {
  seed({ dob: null, created_at: daysAgo(400) });
  const r = await approve();
  expect(r.statusCode).toBe(403);
  expect(r.body.code).toBe('PARENT_DOB_NEEDED');
  expect(status()).toBe('pending');
});

test('a second account made after the child asked, under 30 days old: refused, with the day it can approve', async () => {
  seed({ dob: yearsAgo(30), created_at: daysAgo(2) });
  const r = await approve();
  expect(r.statusCode).toBe(403);
  expect(r.body.code).toBe('PARENT_ACCOUNT_TOO_NEW');
  expect(r.body.approve_from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(status()).toBe('pending');
  expect(db.t('parental_consent_events').filter((e) => e.action === 'approved')).toEqual([]);
});

test('re-asking doesn’t move the bar: the FIRST request counts, not the latest requested_at', async () => {
  seed({ dob: yearsAgo(30), created_at: daysAgo(2) }); // older than requested_at (1 day) but newer than the first ask (3 days)
  db.t('parental_consent_events').push({ child_id: CHILD, parent_phone: '+919822222222', action: 'requested', created_at: daysAgo(1) }); // asked again
  expect((await approve()).body.code).toBe('PARENT_ACCOUNT_TOO_NEW');
});

test('an adult account older than the request: approved, and its account age is logged', async () => {
  seed({ dob: yearsAgo(40), created_at: daysAgo(10) });
  const r = await approve();
  expect(r.statusCode).toBe(200);
  expect(status()).toBe('approved');
  expect(db.t('parental_consent_events').find((e) => e.action === 'approved')).toEqual(expect.objectContaining({ approver_account_age_days: 10, approver_account_created_at: expect.any(String) }));
});

test(`an adult account newer than the request but ${APPROVER_MIN_DAYS}+ days old: approved`, async () => {
  seed({ dob: yearsAgo(40), created_at: daysAgo(APPROVER_MIN_DAYS + 1) });
  db.t('parental_consent_events')[0]!.created_at = daysAgo(APPROVER_MIN_DAYS + 10); // the child first asked before the account was made
  expect((await approve()).statusCode).toBe(200);
});
