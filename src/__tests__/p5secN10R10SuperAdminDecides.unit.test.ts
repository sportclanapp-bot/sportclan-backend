/**
 * Phase 5 security, re-audit round 10 N10-3 (integrity, AD-DOB-ROOT / AD-DOB-CONFIRMED: "a SUPER-admin approves or
 * overrides"). Round 9 N3 stopped an admin deciding their own date-of-birth request — but any `is_admin` account could
 * decide one, and any admin can make any account an admin (PATCH /admin/users/:id { is_admin: true }). So one person
 * with a second account approved their own request: the auditor's route around N3.
 * Now only the server-whitelisted admins (ADMIN_USER_IDS — the server's settings, never set by the app) decide a request
 * (approve, decline, approve again); the list tells the app whether this admin may (`can_decide`).
 */
import { fakeDb } from './helpers/fakeSupabase';

const SUPER = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099'; // whitelisted on the server
const ALT = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000097'; // the same person's second account
const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
process.env.ADMIN_USER_IDS = SUPER;
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), logAdminAction: jest.fn() }));
jest.mock('../utils/sessionRevocation', () => ({ revokeSessionsNow: jest.fn() }));
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest, adminListDobRequests } from '../controllers/dobChange.controller';
// eslint-disable-next-line import/first
import { adminUpdateUser } from '../controllers/admin.controller';
// eslint-disable-next-line import/first
import { requireAdmin } from '../middleware/admin.middleware';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = {}, query: object = {}) => {
  const r: any = { statusCode: 200, body: null, passed: false }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query, body, headers: {} } as any, r, () => { r.passed = true; }); return r;
};
const fresh = () => { db = fakeDb({
  users: [
    { id: SUPER, name: 'Asha', dob: '1980-01-01', is_admin: false, created_at: '2020-01-01T00:00:00Z', deleted_at: null },
    { id: ALT, name: 'Asha 2', dob: '1985-01-01', is_admin: false, created_at: '2020-01-01T00:00:00Z', deleted_at: null },
    { id: P, name: 'P', dob: '1990-06-01', created_at: '2025-01-01T00:00:00Z', deleted_at: null },
  ],
  dob_change_requests: [], admin_actions: [], parental_consents: [], tournament_invites: [], tie_fit_asks: [], team_members: [], match_participants: [], matches: [],
}); };
const dobOf = (u: string) => (db.t('users') as any[]).find((x) => x.id === u).dob;
const decide = async (who: string, id: string, action: string) => { const r = await run(adminDecideDobRequest, who, {}, { id, action }); return `${r.statusCode}${r.body?.code ? ':' + r.body.code : ''}`; };
afterEach(() => jest.useRealTimers());

test('the auditor\'s route around N3: a second account made admin can\'t decide the first account\'s request (or anyone\'s)', async () => {
  fresh(); jest.useFakeTimers().setSystemTime(new Date('2026-12-15T06:00:00Z'));
  // the super-admin makes their second account an admin — allowed (admin management is not this rule) …
  expect((await run(adminUpdateUser, SUPER, { is_admin: true }, { id: ALT })).statusCode).toBe(200);
  expect((await run(requireAdmin, ALT)).passed).toBe(true); // … it passes the admin gate
  const own = await run(requestDobChange, SUPER, { dob: '1981-01-01' });
  expect(own.statusCode).toBe(200);
  const id = own.body.pending.id;
  // … but it decides no date-of-birth request: approve, decline
  expect(await decide(ALT, id, 'approve')).toBe('403:SUPER_ADMIN_ONLY');
  expect(await decide(ALT, id, 'decline')).toBe('403:SUPER_ADMIN_ONLY');
  expect(dobOf(SUPER)).toBe('1980-01-01');
  expect((db.t('dob_change_requests') as any[]).find((x) => x.id === id).status).toBe('pending');
  // nor anyone else's
  const p = await run(requestDobChange, P, { dob: '1990-07-01' });
  expect(await decide(ALT, p.body.pending.id, 'approve')).toBe('403:SUPER_ADMIN_ONLY');
  expect(dobOf(P)).toBe('1990-06-01');
  // the list says so to the app
  expect((await run(adminListDobRequests, ALT, {}, {}, { status: 'pending' })).body.can_decide).toBe(false);
});

test('kept: a super-admin decides anyone else\'s request; never their own (N3)', async () => {
  fresh(); jest.useFakeTimers().setSystemTime(new Date('2026-12-15T06:00:00Z'));
  const p = await run(requestDobChange, P, { dob: '1990-07-01' });
  expect((await run(adminListDobRequests, SUPER, {}, {}, { status: 'pending' })).body.can_decide).toBe(true);
  expect(await decide(SUPER, p.body.pending.id, 'approve')).toBe('200');
  expect(dobOf(P)).toBe('1990-07-01');
  const own = await run(requestDobChange, SUPER, { dob: '1981-01-01' });
  expect(await decide(SUPER, own.body.pending.id, 'approve')).toBe('403:OWN_DOB_REQUEST');
});
