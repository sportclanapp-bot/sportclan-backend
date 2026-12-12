/**
 * Phase 5 security S-17: PD-5 — asking to join a team is refused for a limited child (refuseLimitedMinor), but the
 * captain's approval didn't check again: a request made before the limits applied (or before a parent withdrew) put
 * the child into the team and its chat when approved. Same fake database as E64-004.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { indiaToday, clearConsentCache } from '../utils/parentalConsent';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatsForTeam: jest.fn(async () => undefined), syncAfterSuccess: jest.fn() }));
jest.mock('../utils/blocks', () => ({ blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/activeUser', () => ({ excludeDeletedEmbed: (q: unknown) => q }));
// eslint-disable-next-line import/first
import { decideJoinRequest } from '../controllers/teams.controller';

const TEAM = '11111111-1111-4111-8111-111111111111';
const CAP = '22222222-2222-4222-8222-222222222222';
const KID = '33333333-3333-4333-8333-333333333333';
const t = indiaToday();
const res = () => {
  const r: any = { statusCode: 200, body: null, on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
beforeEach(() => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  clearConsentCache();
  db = fakeDb({
    teams: [{ id: TEAM, name: 'Hadapsar Hawks', join_policy: 'approval' }],
    team_members: [{ id: 'mc', team_id: TEAM, user_id: CAP, role: 'captain' }],
    users: [{ id: CAP, name: 'Cap', dob: '1990-01-01' }, { id: KID, name: 'Kiran', dob: `${Number(t.slice(0, 4)) - 14}${t.slice(4)}` }],
    team_join_requests: [{ id: 'r1', team_id: TEAM, user_id: KID, status: 'pending', requested_at: new Date().toISOString() }],
    team_bans: [],
    notifications: [],
    parental_consents: [],
  });
});
afterEach(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });

test('approving a waiting child\'s old request is refused; the child is not added', async () => {
  const r = res();
  await decideJoinRequest({ userId: CAP, params: { id: TEAM, userId: KID }, body: { status: 'approved' }, query: {}, headers: {} } as never, r);
  expect([r.statusCode, r.body?.code]).toEqual([403, 'USER_NEEDS_PARENT_APPROVAL']);
  expect(db.t('team_members').map((m) => m.user_id)).toEqual([CAP]);
});

test('once a parent approved, the captain\'s approval goes through', async () => {
  db.t('parental_consents').push({ child_id: KID, status: 'approved' });
  const r = res();
  await decideJoinRequest({ userId: CAP, params: { id: TEAM, userId: KID }, body: { status: 'approved' }, query: {}, headers: {} } as never, r);
  expect(r.statusCode).toBe(200);
  expect(db.t('team_members').map((m) => m.user_id).sort()).toEqual([CAP, KID].sort());
});
