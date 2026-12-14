/**
 * Phase 5 security, re-audit round 10 N10-6: a captain's add, his approval of a join request and his bulk add each said
 * a block existed — "You can’t add this person." (a line used for blocks only), "This user can’t join — a block exists
 * with a team member." — so a captain who knows player P learnt that P has a block with SOMEONE on his team (the group
 * and match analogues: "… a block exists with a group / match member."). Now each of these reads exactly as a player who
 * can't be added yet (PD-5): the same status, words and code — a block between other people is theirs, not his to learn.
 */
import { fakeDb } from './helpers/fakeSupabase';

const C = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'; // captain
const M = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // a team-mate (P blocked him)
const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // an adult who blocked M
const K = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004'; // a limited minor (PD-5)
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010';
const MX = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000030'; // a casual match C made, Mo playing
const G = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000020'; // a group chat C runs (admin), Mo in it
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === T && u === C), getTeamRole: jest.fn(async (t: string, u: string) => (t === T && u === C ? 'captain' : null)), isTeamCaptain: jest.fn(async (t: string, u: string) => t === T && u === C) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { addTeamMember, decideJoinRequest } from '../controllers/teams.controller';
// eslint-disable-next-line import/first
import { bulkPlayers } from '../controllers/bulkAdd.controller';
// eslint-disable-next-line import/first
import { addMember } from '../controllers/messages.controller';
// eslint-disable-next-line import/first
import { decideMatchJoinRequest } from '../controllers/matchJoinRequests.controller';
// eslint-disable-next-line import/first
import { refuseLimitedTarget, clearConsentCache } from '../utils/parentalConsent';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null, passed: false, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r, () => { r.passed = true; }); return r;
};
const seed = () => { db = fakeDb({
  users: [
    { id: C, name: 'Cap', phone: '+919800000001', dob: '1990-01-01', created_at: '2020-01-01T00:00:00Z', deleted_at: null },
    { id: M, name: 'Mo', phone: '+919800000002', dob: '1990-01-01', created_at: '2020-01-01T00:00:00Z', deleted_at: null },
    { id: P, name: 'Pia', phone: '+919800000003', dob: '1990-01-01', created_at: '2020-01-01T00:00:00Z', deleted_at: null },
    { id: K, name: 'Kid', phone: '+919800000004', dob: '2015-01-01', created_at: '2026-01-01T00:00:00Z', deleted_at: null },
  ],
  user_blocks: [{ id: 'b1', blocker_id: P, blocked_id: M }],
  teams: [{ id: T, name: 'Lions', join_code: 'ABC123', deleted_at: null, is_public: true, join_policy: 'approval' }],
  team_members: [{ id: 'm1', team_id: T, user_id: C, role: 'captain' }, { id: 'm2', team_id: T, user_id: M, role: 'player' }],
  team_join_requests: [{ id: 'r1', team_id: T, user_id: P, status: 'pending' }, { id: 'r2', team_id: T, user_id: K, status: 'pending' }],
  follow_relationships: [{ id: 'f1', follower_id: C, following_id: P }, { id: 'f2', follower_id: C, following_id: K }], // he knows both
  team_bans: [], tournament_entries: [], parental_consents: [], parental_consent_events: [], notifications: [],
  chats: [{ id: G, is_group: true, name: 'G', deleted_at: null }], chat_participants: [{ id: 'c1', chat_id: G, user_id: C, role: 'admin', left_at: null }, { id: 'c2', chat_id: G, user_id: M, role: 'member', left_at: null }], tournament_chats: [], match_chats: [],
  matches: [{ id: MX, created_by: C, status: 'scheduled', sport_id: 's', tournament_id: null, deleted_at: null }], match_participants: [{ id: 'p1', match_id: MX, user_id: M, team_side: 'A' }], match_join_requests: [{ id: 'j1', match_id: MX, user_id: P, status: 'pending' }],
}); };
const limitedBody = async () => { seed(); const r = await run(refuseLimitedTarget('user_id'), C, { user_id: K }); expect(r.statusCode).toBe(403); return JSON.stringify(r.body); };
beforeEach(() => { process.env.PARENT_APPROVAL_ENFORCED = 'on'; clearConsentCache(); });
afterEach(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });

test('a captain adds P (who blocked his team-mate): the same answer as a player who can\'t be added yet — no word of a block', async () => {
  const limited = await limitedBody();
  seed();
  const r = await run(addTeamMember, C, { user_id: P }, { id: T });
  expect(r.statusCode).toBe(403);
  expect(JSON.stringify(r.body)).toBe(limited);
  expect(JSON.stringify(r.body)).not.toMatch(/block|this person/i);
  expect(db.t('team_members')).toHaveLength(2);
});

test('he approves P\'s join request: the same answer as approving a limited minor\'s', async () => {
  seed();
  const kid = await run(decideJoinRequest, C, { status: 'approved' }, { id: T, userId: K });
  seed();
  const r = await run(decideJoinRequest, C, { status: 'approved' }, { id: T, userId: P });
  expect([r.statusCode, JSON.stringify(r.body)]).toEqual([kid.statusCode, JSON.stringify(kid.body)]);
  expect(JSON.stringify(r.body)).not.toMatch(/block/i);
  expect(db.t('team_members')).toHaveLength(2);
});

test('his bulk add: P\'s line reads exactly as the limited minor\'s', async () => {
  seed();
  const r = await run(bulkPlayers, C, { text: 'Pia, +919800000003\nKid, +919800000004' }, { id: T });
  expect(r.statusCode).toBe(200);
  const [pia, kid] = r.body.lines as Array<{ status: string; error?: string }>;
  expect([pia.status, pia.error]).toEqual([kid.status, kid.error]);
  expect(pia.error).toBe('This player can’t be added yet.');
});

test('the group analogue: adding P to a group with Mo in it reads as adding a limited minor — no "a block exists with a group member"', async () => {
  const limited = await limitedBody();
  seed();
  const r = await run(addMember, C, { user_id: P }, { id: G });
  expect(r.statusCode).toBe(403);
  expect(JSON.stringify(r.body)).toBe(limited);
  expect(db.t('chat_participants')).toHaveLength(2);
});

test('the match analogue: the creator approving P\'s request to join (Mo plays) — no "a block exists with a match member"', async () => {
  const limited = await limitedBody();
  seed();
  const r = await run(decideMatchJoinRequest, C, { status: 'approved' }, { id: MX, userId: P });
  expect(r.statusCode).toBe(403);
  expect(JSON.stringify(r.body)).toBe(limited);
  expect(db.t('match_participants')).toHaveLength(1);
});
