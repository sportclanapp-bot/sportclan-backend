/**
 * Phase 5 security, re-audit round 9 N2 (AD-DOB-N2, decided 15 Dec 2026 by the decision rule — reversible, Dipak to
 * confirm): the cool-down's admin override could never be used on a real request. A request inside the 30 days was
 * refused at POST /users/me/dob-request (409 DOB_COOLDOWN), so no such request ever reached the admin list — the
 * auditor's probe C1: "approve1:200 | request inside window: 409:DOB_COOLDOWN | admin pending list: 0". A genuine
 * urgent correction (the approved date was itself a typo) had no way through.
 * Now the request REACHES the admin list marked "needs an override"; the person is told "Waiting for an admin: your last
 * change was on <date>…"; approving it without override + a reason is refused (the gate stays); with them it is
 * approved, the reason kept and logged.
 */
import { fakeDb } from './helpers/fakeSupabase';

const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099';
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
const mockLog = jest.fn();
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), logAdminAction: (...a: unknown[]) => mockLog(...a) }));
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest, adminListDobRequests, getMyDobRequest } from '../controllers/dobChange.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = {}, query: object = {}) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query, body, headers: {} } as any, r); return r;
};
const at = (iso: string) => jest.useFakeTimers().setSystemTime(new Date(iso));
afterEach(() => jest.useRealTimers());
beforeEach(() => mockLog.mockClear());
const fresh = () => { db = fakeDb({
  users: [
    { id: P, name: 'P', username: 'p', dob: '1990-06-01', created_at: '2025-01-01T00:00:00Z', deleted_at: null },
    { id: ADMIN, name: 'Admin', dob: '1980-01-01', is_admin: true, created_at: '2020-01-01T00:00:00Z', deleted_at: null },
  ],
  dob_change_requests: [], admin_actions: [], parental_consents: [], tournament_invites: [], tie_fit_asks: [], team_members: [], match_participants: [], matches: [],
}); };
const approve = async (id: string, body: object = {}) => { const r = await run(adminDecideDobRequest, ADMIN, body, { id, action: 'approve' }); return `${r.statusCode}${r.body?.code ? ':' + r.body.code : ''}`; };
const dob = () => (db.t('users') as any[]).find((u) => u.id === P).dob;

test('aud9 C1 (regression): a request inside the 30 days reaches the admin list, marked "needs an override" — the person is told', async () => {
  fresh(); at('2026-12-15T06:00:00Z');
  const r1 = await run(requestDobChange, P, { dob: '1990-07-01' });
  const a1 = await approve(r1.body.pending.id);
  at('2026-12-20T06:00:00Z');
  const r2 = await run(requestDobChange, P, { dob: '1990-08-01' }); // the approved date was itself a typo
  const list = await run(adminListDobRequests, ADMIN, {}, {}, { status: 'pending' });
  expect(`approve1:${a1} | request inside window: ${r2.statusCode}:${r2.body?.code ?? 'ok'} | admin pending list: ${list.body?.requests?.length}`)
    .toBe('approve1:200 | request inside window: 200:ok | admin pending list: 1');
  expect(r2.body.pending).toMatchObject({ requested_dob: '1990-08-01', needs_override: true, last_changed_on: '2026-12-15' });
  expect(r2.body.pending.message).toBe('Waiting for an admin: your last change was on 15 Dec 2026. A date of birth changes once every 30 days, so before 14 Jan 2027 an admin has to approve it early.');
  // the person's own screen says it too
  const g = (await run(getMyDobRequest, P)).body;
  expect(g.pending).toMatchObject({ needs_override: true, last_changed_on: '2026-12-15' });
  expect(g.next_change_from).toBe('2027-01-14');
  // the admin row is marked
  const row = list.body.requests[0];
  expect(row).toMatchObject({ user_id: P, needs_override: true });
  expect(row.history.next_change_from).toBe('2027-01-14');
});

test('the gate stays at approval: refused without override + a reason; with them approved, the reason kept and logged', async () => {
  fresh(); at('2026-12-15T06:00:00Z');
  const r1 = await run(requestDobChange, P, { dob: '1990-07-01' });
  await approve(r1.body.pending.id);
  at('2026-12-20T06:00:00Z');
  const id = (await run(requestDobChange, P, { dob: '1990-08-01' })).body.pending.id;
  expect(await approve(id)).toBe('409:DOB_COOLDOWN');
  expect(await approve(id, { override: true, reason: 'typo' })).toBe('409:DOB_COOLDOWN');
  expect(dob()).toBe('1990-07-01');
  expect(await approve(id, { override: true, reason: 'The approved date was a typo — certificate seen' })).toBe('200');
  expect(dob()).toBe('1990-08-01');
  expect((db.t('dob_change_requests') as any[]).find((x) => x.id === id).override_reason).toBe('The approved date was a typo — certificate seen');
  expect(mockLog).toHaveBeenCalledWith(ADMIN, 'dob_cooldown_override', 'user', P, expect.stringContaining('The approved date was a typo'));
});

test('kept: outside the 30 days a request is an ordinary one — not marked, approved without an override', async () => {
  fresh(); at('2026-12-15T06:00:00Z');
  const r = await run(requestDobChange, P, { dob: '1990-07-01' });
  expect(r.body.pending).toMatchObject({ needs_override: false });
  expect(r.body.pending.message).toBeUndefined();
  const list = await run(adminListDobRequests, ADMIN, {}, {}, { status: 'pending' });
  expect(list.body.requests[0].needs_override).toBe(false);
  expect(await approve(r.body.pending.id)).toBe('200');
});
