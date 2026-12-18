/**
 * Phase 5 security SEC-W-4 (S-11; Dipak 12 Dec 2026): a captain could put ANY SportClan account in their tournament
 * squad (no consent, no block check), and "one squad per tournament" then kept that player out of their real team's
 * squad. A squad is now the team's members + typed guest names (saved at once); an account from outside the roster
 * gets a squad invitation it accepts (or declines) under Invitations; never someone blocked either way.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `abababab-abab-4bab-8bab-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const CAP = id(3); const P1 = id(4); const OUT = id(5); const BLOCKER = id(6);
const TA = id(10);
const mk = () => fakeDb({
  tournaments: [{ id: T, name: 'Cup', created_by: ORG, parent_id: null, settings: { v: 1 }, fixtures_generated: false, registration_deadline: null, entry_kind: 'team', format: 'league' }],
  tournament_organisers: [],
  tournament_entries: [{ tournament_id: T, team_id: TA, status: 'approved' }],
  teams: [{ id: TA, name: 'Lions', created_by: CAP }],
  team_members: [{ team_id: TA, user_id: CAP, role: 'captain', jersey_number: 1 }, { team_id: TA, user_id: P1, role: 'player', jersey_number: 7 }],
  users: [CAP, P1, OUT, ORG, BLOCKER].map((u, i) => ({ id: u, name: ['Cap', 'Ravi', 'Outsider', 'Org', 'Blocker'][i], deleted_at: null })),
  tournament_squads: [], matches: [], match_events: [], tournament_invites: [], user_blocks: [{ id: 'b', blocker_id: BLOCKER, blocked_id: CAP }],
});
let db = mk();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const notes: Array<{ ids: string[]; type: string }> = [];
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async (ids: string[], n: { type: string }) => { notes.push({ ids, type: n.type }); }), notifyUser: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async (a: string, b: string) => [a, b].includes(BLOCKER) && [a, b].includes(CAP)) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncTournamentChatsForTeam: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { setSquad, getSquad } from '../controllers/squads.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';

const run = async (fn: any, userId: string, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: { ...params }, body, query: {}, headers: {} } as any, r);
  return r;
};
beforeEach(() => { db = mk(); notes.length = 0; });
const squadIds = () => db.t('tournament_squads').filter((r) => !r.removed_at).map((r) => r.user_id ?? `g:${r.guest_name}`);

test('members and typed guest names go in at once; an outside account is invited, not put in the squad', async () => {
  const r = await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP }, { user_id: P1 }, { guest_name: 'Raju' }, { user_id: OUT, jersey_number: 11 }] });
  expect(r.statusCode).toBe(200);
  expect(squadIds()).toEqual([CAP, P1, 'g:Raju']);
  expect(r.body.not_invited ?? []).toEqual([]);
  expect(r.body.invited).toEqual([{ user_id: OUT, name: 'Outsider' }]);
  expect(db.t('tournament_invites')).toEqual([expect.objectContaining({ kind: 'squad', team_id: TA, user_id: OUT, jersey_number: 11, invited_by: CAP, status: 'pending' })]);
  expect(notes).toEqual([expect.objectContaining({ ids: [OUT], type: 'tournament_invite' })]);
});

test('the player accepts: in the squad (with the shirt number asked); declining leaves them out', async () => {
  await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP }, { user_id: OUT, jersey_number: 11 }] });
  const inviteId = db.t('tournament_invites')[0]!.id as string;
  expect((await run(answerInvite, OUT, { inviteId, action: 'accept' })).statusCode).toBe(200);
  const g = await run(getSquad, CAP, { id: T, teamId: TA });
  expect(g.body.players).toContainEqual(expect.objectContaining({ user_id: OUT, jersey_number: 11 }));
  db = mk();
  await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: OUT }] });
  await run(answerInvite, OUT, { inviteId: db.t('tournament_invites')[0]!.id as string, action: 'decline' });
  expect(squadIds()).not.toContain(OUT);
});

test('never someone blocked either way: not invited, and said so', async () => {
  const r = await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP }, { user_id: BLOCKER }] });
  expect(r.body.not_invited).toEqual([expect.objectContaining({ user_id: BLOCKER })]);
  expect(db.t('tournament_invites')).toEqual([]);
  expect(squadIds()).toEqual([CAP]);
});

test('the organiser’s save follows the same rule', async () => {
  await run(setSquad, ORG, { id: T, teamId: TA }, { players: [{ user_id: CAP }, { user_id: OUT }] });
  expect(squadIds()).toEqual([CAP]);
  expect(db.t('tournament_invites')).toEqual([expect.objectContaining({ kind: 'squad', invited_by: ORG })]);
});

test('accepted before any squad was saved: the team’s members stay in it (it isn’t a squad of one)', async () => {
  await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: OUT }] });
  expect(squadIds()).toEqual([]);
  await run(answerInvite, OUT, { inviteId: db.t('tournament_invites')[0]!.id as string, action: 'accept' });
  expect(squadIds().sort()).toEqual([CAP, P1, OUT].sort());
});
