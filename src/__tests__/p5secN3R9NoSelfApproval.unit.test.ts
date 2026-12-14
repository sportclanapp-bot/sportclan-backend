/**
 * Phase 5 security, re-audit round 9 N3 (integrity): an admin could approve their OWN date-of-birth request —
 * adminDecideDobRequest never compared the request's person with the deciding admin. The auditor's probe C3:
 *   own request:200 own approval:200 dob=1981-01-01
 * "An admin checks it" was void for admins (and, with an override, the 30-day cool-down too). Now another admin decides
 * it: deciding one's own request — approve, decline, or "approve again" — is refused (403 OWN_DOB_REQUEST); the list
 * marks the admin's own row; they can still withdraw it themself.
 */
import { fakeDb } from './helpers/fakeSupabase';

const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099';
const ADMIN2 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000098';
process.env.ADMIN_USER_IDS = [ADMIN, ADMIN2].join(','); // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest, adminListDobRequests, cancelMyDobRequest } from '../controllers/dobChange.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = {}, query: object = {}) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query, body, headers: {} } as any, r); return r;
};
afterEach(() => jest.useRealTimers());
const fresh = () => { db = fakeDb({
  users: [
    { id: P, name: 'P', dob: '1990-06-01', created_at: '2025-01-01T00:00:00Z', deleted_at: null },
    { id: ADMIN, name: 'Admin', dob: '1980-01-01', is_admin: true, created_at: '2020-01-01T00:00:00Z', deleted_at: null },
    { id: ADMIN2, name: 'Admin Two', dob: '1982-01-01', is_admin: true, created_at: '2020-01-01T00:00:00Z', deleted_at: null },
  ],
  dob_change_requests: [], admin_actions: [], parental_consents: [], tournament_invites: [], tie_fit_asks: [], team_members: [], match_participants: [], matches: [],
}); };
const dobOf = (u: string) => (db.t('users') as any[]).find((x) => x.id === u).dob;
const decide = async (who: string, id: string, action: string) => { const r = await run(adminDecideDobRequest, who, {}, { id, action }); return `${r.statusCode}${r.body?.code ? ':' + r.body.code : ''}`; };

test('aud9 C3 (regression): an admin can\'t approve (or decline) their own request — another admin decides it', async () => {
  fresh(); jest.useFakeTimers().setSystemTime(new Date('2026-12-15T06:00:00Z'));
  const r = await run(requestDobChange, ADMIN, { dob: '1981-01-01' });
  expect(r.statusCode).toBe(200);
  const id = r.body.pending.id;
  expect(await decide(ADMIN, id, 'approve')).toBe('403:OWN_DOB_REQUEST');
  expect(await decide(ADMIN, id, 'decline')).toBe('403:OWN_DOB_REQUEST');
  expect(dobOf(ADMIN)).toBe('1980-01-01');
  expect((db.t('dob_change_requests') as any[]).find((x) => x.id === id).status).toBe('pending');
  // the list marks it for them; another admin sees it as anyone's
  const mine = await run(adminListDobRequests, ADMIN, {}, {}, { status: 'pending' });
  const theirs = await run(adminListDobRequests, ADMIN2, {}, {}, { status: 'pending' });
  expect([mine.body.requests[0].own, theirs.body.requests[0].own]).toEqual([true, false]);
  expect(await decide(ADMIN2, id, 'approve')).toBe('200');
  expect(dobOf(ADMIN)).toBe('1981-01-01');
  // "approve again" (the re-check) of their own approved request is another admin's too
  expect(await decide(ADMIN, id, 'approve')).toBe('403:OWN_DOB_REQUEST');
});

test('kept: an admin decides anyone else\'s request; an admin withdraws their own', async () => {
  fresh(); jest.useFakeTimers().setSystemTime(new Date('2026-12-15T06:00:00Z'));
  const p = await run(requestDobChange, P, { dob: '1990-07-01' });
  expect(await decide(ADMIN, p.body.pending.id, 'approve')).toBe('200');
  expect(dobOf(P)).toBe('1990-07-01');
  const own = await run(requestDobChange, ADMIN, { dob: '1981-01-01' });
  expect((await run(cancelMyDobRequest, ADMIN)).body).toEqual({ ok: true });
  expect((db.t('dob_change_requests') as any[]).find((x) => x.id === own.body.pending.id).status).toBe('cancelled');
});
