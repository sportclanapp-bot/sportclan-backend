/**
 * Phase 5 security SEC-W-8 (S-21; Dipak 12 Dec 2026): organiser powers over other people without their say.
 *  - entering a team the organiser doesn't run (direct add, bulk-teams, late entry, replacement) → an entry invitation
 *    its captain / co-captain accepts; bulk-teams never makes a team in a stranger's name — the team is made only for
 *    a captain who says yes;
 *  - naming a tournament official (or a co-organiser) → an invitation the person accepts;
 *  - reassign-organiser → platform admins only (the handover is the user path);
 *  - never across a block.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const ORG = id(1); const CAP = id(2); const VICE = id(3); const OFFICIAL = id(4); const NEWCAP = id(5); const T = id(10); const TEAM = id(20); const SPORT = id(30);
const mkDb = () => fakeDb({
  users: [ORG, CAP, VICE, OFFICIAL, NEWCAP].map((u, i) => ({ id: u, name: ['Org', 'Cap', 'Vice', 'Offi', 'Newcap'][i], phone: `+91980000000${i}`, discoverability: 'everyone', deleted_at: null })),
  tournaments: [{ id: T, name: 'Cup', status: 'upcoming', sport_id: SPORT, max_teams: 8, created_by: ORG, settings: { v: 1 }, start_date: '2026-12-20', entry_kind: 'team', fixtures_generated: false, format: 'league', parent_id: null, is_parent: false, entry_code: 'CUP' }],
  teams: [{ id: TEAM, name: 'Kings', sport_id: SPORT, deleted_at: null, created_by: CAP }],
  team_members: [{ id: 'm1', team_id: TEAM, user_id: CAP, role: 'captain' }, { id: 'm2', team_id: TEAM, user_id: VICE, role: 'vice_captain' }],
  tournament_entries: [], tournament_invites: [], tournament_officials: [], tournament_organisers: [], user_blocks: [], follow_relationships: [], tournament_changes: [],
});
let db = mkDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const notes: Array<{ ids: string[]; type: string; data: Record<string, unknown> }> = [];
jest.mock('../utils/notify', () => ({
  notifyUsers: jest.fn(async (ids: string[], n: { type: string; data: Record<string, unknown> }) => { notes.push({ ids, type: n.type, data: n.data }); }),
  notifyUser: jest.fn(), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn(),
}));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncTournamentChatsForTeam: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football', name: 'Football' })) }));
jest.mock('../utils/testContent', () => ({ hideTestFor: jest.fn(async () => false), excludeTest: (q: unknown) => q, testUserIdSet: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), userIsAdmin: jest.fn(async () => false), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { directAddTeam, reassignTournamentOrganiser } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { addTournamentOfficial } from '../controllers/features.controller';
// eslint-disable-next-line import/first
import { bulkTeams } from '../controllers/bulkAdd.controller';
// eslint-disable-next-line import/first
import { answerInvite, listMyInvites } from '../controllers/tournamentInvites.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: T }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
beforeEach(() => { db = mkDb(); notes.length = 0; });
const entries = () => db.t('tournament_entries');
const invites = () => db.t('tournament_invites');

test('entering a team the organiser doesn’t run: an invitation to its captain and co-captain, no entry', async () => {
  const r = await run(directAddTeam, ORG, { team_id: TEAM });
  expect(r.statusCode).toBe(200);
  expect(r.body).toEqual(expect.objectContaining({ invited: true, entry: null }));
  expect(entries()).toEqual([]);
  expect(invites()).toEqual([expect.objectContaining({ kind: 'entry', tournament_id: T, team_id: TEAM, user_id: CAP, invited_by: ORG, status: 'pending' })]);
  expect(notes).toEqual([expect.objectContaining({ ids: [CAP, VICE], type: 'tournament_invite', data: expect.objectContaining({ kind: 'entry', tournamentId: T, screen: 'TournamentInvites' }) })]);
});

test('the co-captain sees it under Invitations and accepts: the team is entered (approved); the organiser is told', async () => {
  await run(directAddTeam, ORG, { team_id: TEAM });
  const mine = await run(listMyInvites, VICE);
  expect(mine.body.invites).toEqual([expect.objectContaining({ kind: 'entry', tournament: { id: T, name: 'Cup' }, team: { id: TEAM, name: 'Kings' }, invited_by: expect.objectContaining({ id: ORG }) })]);
  const r = await run(answerInvite, VICE, {}, { inviteId: invites()[0]!.id as string, action: 'accept' });
  expect(r.statusCode).toBe(200);
  expect(entries()).toEqual([expect.objectContaining({ tournament_id: T, team_id: TEAM, status: 'approved' })]);
  expect(invites()[0]!.status).toBe('accepted');
  expect(notes.some((n) => n.ids[0] === ORG && n.type === 'tournament_invite_answered')).toBe(true);
});

test('declined: nothing entered; a stranger can’t answer it', async () => {
  await run(directAddTeam, ORG, { team_id: TEAM });
  const inviteId = invites()[0]!.id as string;
  expect((await run(answerInvite, OFFICIAL, {}, { inviteId, action: 'accept' })).statusCode).toBe(404);
  expect((await run(answerInvite, CAP, {}, { inviteId, action: 'decline' })).body.status).toBe('declined');
  expect(entries()).toEqual([]);
});

test('never across a block: the captain blocked the organiser → refused, nothing sent', async () => {
  db.t('user_blocks').push({ id: 'b1', blocker_id: CAP, blocked_id: ORG });
  const r = await run(directAddTeam, ORG, { team_id: TEAM });
  expect(r.statusCode).toBe(403);
  expect(r.body.code).toBe('BLOCKED');
  expect(invites()).toEqual([]);
});

test('bulk-teams never makes a team in a stranger’s name: an invitation; the team is made only when they accept', async () => {
  const r = await run(bulkTeams, ORG, { text: 'Rookies, ROK, +919800000004', apply: true });
  expect(r.body.lines[0]).toEqual(expect.objectContaining({ status: 'invited' }));
  expect(db.t('teams')).toHaveLength(1);
  expect(invites()).toEqual([expect.objectContaining({ kind: 'entry', team_id: null, team_name: 'Rookies', short_name: 'ROK', user_id: NEWCAP })]);
  const ok = await run(answerInvite, NEWCAP, {}, { inviteId: invites()[0]!.id as string, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  const made = db.t('teams').find((t) => t.name === 'Rookies')!;
  expect(made).toEqual(expect.objectContaining({ created_by: NEWCAP, short_name: 'ROK' }));
  expect(db.t('team_members')).toContainEqual(expect.objectContaining({ team_id: made.id, user_id: NEWCAP, role: 'captain' }));
  expect(entries()).toEqual([expect.objectContaining({ team_id: made.id, status: 'approved' })]);
});

test('naming an official is an invitation; the role is theirs once they accept', async () => {
  const r = await run(addTournamentOfficial, ORG, { user_id: OFFICIAL, role: 'referee' });
  expect(r.body).toEqual(expect.objectContaining({ invited: true }));
  expect(db.t('tournament_officials')).toEqual([]);
  expect((await run(answerInvite, CAP, {}, { inviteId: invites()[0]!.id as string, action: 'accept' })).statusCode).toBe(404); // only the person named
  const ok = await run(answerInvite, OFFICIAL, {}, { inviteId: invites()[0]!.id as string, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  expect(db.t('tournament_officials')).toEqual([expect.objectContaining({ tournament_id: T, user_id: OFFICIAL, role: 'referee' })]);
});

test('reassign-organiser: the creator is refused (use the handover); admins only', async () => {
  const r = await run(reassignTournamentOrganiser, ORG, { user_id: CAP });
  expect(r.statusCode).toBe(403);
  expect(r.body.code).toBe('USE_HANDOVER');
  expect(db.t('tournaments')[0]!.created_by).toBe(ORG);
});
