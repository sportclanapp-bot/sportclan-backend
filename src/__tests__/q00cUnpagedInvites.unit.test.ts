/**
 * QUEUE 00c (19 Dec 2026, the QUEUE 00 kit helper; badminton / table tennis / tennis / pickleball `run_swiss`): reads of
 * the invitation / bulk-add family that stopped at PostgREST's 1000 rows.
 *  - teamForNewEntry: a captain accepting a bulk-teams entry invitation for "BM Corp F 173579" — their own team of that
 *    name sat past their first 1000 captain rows, so a SECOND team of that name (only them in it) was made and entered;
 *  - bulkAdd usersByPhone: the organiser's teams were read once, so someone sharing a team past row 1000 was "not known"
 *    and their line masked (SEC-W-2 must still mask a real stranger);
 *  - the sweep of the same files: my invitations (mine + the teams I captain), a tournament's invitations, a team's
 *    managers (who an entry invitation is addressed to / who is told), the confirm-fit replay's answered asks, the
 *    doubles event's people, and the related entries' team names.
 * The fake answers at most 1000 rows a request (maxRows), as PostgREST does.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const tid = (n: number) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`;
const ORG = id(1); const CAP = id(2); const VICE = id(3); const PAT = id(4); const STRANGER = id(5); const T = id(10); const SPORT = id(30);
const N = 1500; const HIT = 1400; // past the first 1000 rows
const tournament = { id: T, name: 'Cup', status: 'upcoming', sport_id: SPORT, max_teams: null, created_by: ORG, settings: { v: 1 }, start_date: '2026-12-20', entry_kind: 'team', fixtures_generated: false, format: 'league', parent_id: null, is_parent: false, entry_code: 'CUP' };
const user = (u: string, name: string, i: number) => ({ id: u, name, username: name.toLowerCase(), phone: `+9198000000${String(i).padStart(2, '0')}`, discoverability: 'everyone', deleted_at: null, suspended_at: null });
const baseUsers = [user(ORG, 'Org', 1), user(CAP, 'Cap', 2), user(VICE, 'Vice', 3), user(PAT, 'Pat', 4), user(STRANGER, 'Stra', 5)];
const empty = { tournament_entries: [], tournament_invites: [], tournament_officials: [], tournament_organisers: [], user_blocks: [], follow_relationships: [], tournament_changes: [], team_join_requests: [], team_bans: [] };

let db = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const notes: Array<{ ids: string[]; type: string }> = [];
jest.mock('../utils/notify', () => ({
  notifyUsers: jest.fn(async (ids: string[], n: { type: string }) => { notes.push({ ids, type: n.type }); }),
  notifyUser: jest.fn(), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn(),
}));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncTournamentChatsForTeam: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', name: 'Badminton' })) }));
jest.mock('../utils/testContent', () => ({ hideTestFor: jest.fn(async () => false), excludeTest: (q: unknown) => q, testUserIdSet: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), userIsAdmin: jest.fn(async () => false), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { answerInvite, listMyInvites, listTournamentInvites } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { bulkTeams, bulkPlayers } from '../controllers/bulkAdd.controller';
// eslint-disable-next-line import/first
import { teamManagers } from '../utils/tournamentInvites';
// eslint-disable-next-line import/first
import { unanswered, getPairs, relatedEntries } from '../controllers/pairEntries.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: T }, query: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query, body, headers: {} } as any, r);
  return r;
};
beforeEach(() => { notes.length = 0; });
/** `who` in N teams with `role` (team rows embed their team, as the select's `team:teams!team_id(...)` answers). */
const teamsOf = (who: string, role: string, name = (i: number) => `Old team ${i}`) => {
  const teams = Array.from({ length: N }, (_, i) => ({ id: tid(i), name: name(i), short_name: 'OLD', sport_id: SPORT, deleted_at: null, created_by: who, kind: 'club' }));
  const members = teams.map((t, i) => ({ id: `m${String(i).padStart(5, '0')}`, team_id: t.id, user_id: who, role, team: { id: t.id, name: t.name, sport_id: SPORT, deleted_at: null, short_name: t.short_name } }));
  return { teams, members };
};

test('00c: accepting a new-team entry invitation enters the captain’s OWN team of that name past their first 1000 captain rows — no second team', async () => {
  const { teams, members } = teamsOf(CAP, 'captain', (i) => (i === HIT ? 'BM Corp F 173579' : `Old team ${i}`));
  const players = [PAT, VICE].map((u, k) => ({ id: `p${k}`, team_id: tid(HIT), user_id: u, role: 'player' }));
  db = fakeDb({ ...empty, users: baseUsers, tournaments: [tournament], teams, team_members: [...members, ...players],
    tournament_invites: [{ id: id(900), kind: 'entry', tournament_id: T, user_id: CAP, team_id: null, team_name: 'BM Corp F 173579', short_name: 'BCF', invited_by: ORG, status: 'pending', options: null, created_at: '2026-12-19T00:00:00Z' }] }, { maxRows: 1000 });
  const r = await run(answerInvite, CAP, {}, { inviteId: id(900), action: 'accept' });
  expect(r.statusCode).toBe(200);
  expect(db.t('teams')).toHaveLength(N); // nothing made
  expect(db.t('teams').filter((t) => t.name === 'BM Corp F 173579')).toHaveLength(1);
  expect(db.t('tournament_entries')).toEqual([expect.objectContaining({ tournament_id: T, team_id: tid(HIT), status: 'approved' })]);
  expect(db.t('tournament_invites')[0]!.status).toBe('accepted');
});

test('00c control: a captain with no team of that name gets one made in their name (the invitation semantics stand)', async () => {
  const { teams, members } = teamsOf(CAP, 'captain');
  db = fakeDb({ ...empty, users: baseUsers, tournaments: [tournament], teams, team_members: members,
    tournament_invites: [{ id: id(901), kind: 'entry', tournament_id: T, user_id: CAP, team_id: null, team_name: 'Rookies', short_name: 'ROK', invited_by: ORG, status: 'pending', options: null, created_at: '2026-12-19T00:00:00Z' }] }, { maxRows: 1000 });
  const r = await run(answerInvite, CAP, {}, { inviteId: id(901), action: 'accept' });
  expect(r.statusCode).toBe(200);
  const made = db.t('teams').filter((t) => t.name === 'Rookies');
  expect(made).toEqual([expect.objectContaining({ created_by: CAP, short_name: 'ROK', sport_id: SPORT })]);
  expect(db.t('team_members')).toContainEqual(expect.objectContaining({ team_id: made[0]!.id, user_id: CAP, role: 'captain' }));
  expect(db.t('tournament_entries')).toEqual([expect.objectContaining({ team_id: made[0]!.id, status: 'approved' })]);
});

test('00c: a failed read of the captain’s teams makes nothing (no second team on an error)', async () => {
  const { teams, members } = teamsOf(CAP, 'captain', (i) => (i === HIT ? 'BM Corp F 173579' : `Old team ${i}`));
  db = fakeDb({ ...empty, users: baseUsers, tournaments: [tournament], teams, team_members: members,
    tournament_invites: [{ id: id(902), kind: 'entry', tournament_id: T, user_id: CAP, team_id: null, team_name: 'BM Corp F 173579', short_name: 'BCF', invited_by: ORG, status: 'pending', options: null, created_at: '2026-12-19T00:00:00Z' }] },
  { maxRows: 1000, fail: (table, op, q) => (table === 'team_members' && op === 'select' && String(q.cols).includes('team:teams') ? { message: 'boom' } : null) });
  const r = await run(answerInvite, CAP, {}, { inviteId: id(902), action: 'accept' });
  expect(r.statusCode).toBe(500);
  expect(db.t('teams')).toHaveLength(N);
  expect(db.t('tournament_entries')).toEqual([]);
  expect(db.t('tournament_invites')[0]!.status).toBe('pending');
});

test('bulkAdd: a teammate from the organiser’s team past row 1000 is known (not masked); a stranger still is (SEC-W-2)', async () => {
  const { teams, members } = teamsOf(ORG, 'player');
  db = fakeDb({ ...empty, users: baseUsers, tournaments: [tournament], teams, team_members: [...members, { id: 'z-pat', team_id: tid(HIT), user_id: PAT, role: 'player' }] }, { maxRows: 1000 });
  const r = await run(bulkTeams, ORG, { text: 'Pat XI, PXI, +919800000004\nStra XI, SXI, +919800000005' });
  expect(r.statusCode).toBe(200);
  expect(r.body.lines[0]).toEqual(expect.objectContaining({ status: 'new_team', captain: { id: PAT, name: 'Pat' } }));
  expect(r.body.lines[0].on_sportclan).toBeUndefined();
  expect(r.body.lines[1]).toEqual(expect.objectContaining({ status: 'new_team', captain: null, on_sportclan: true, team_id: null }));
});

test('bulkPlayers: every captain / co-captain of the team is told of the organiser’s suggestion (past 1000 managers)', async () => {
  const TM = tid(7);
  const vices = Array.from({ length: 1100 }, (_, i) => ({ id: `v${String(i).padStart(5, '0')}`, team_id: TM, user_id: `cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, '0')}`, role: 'vice_captain' }));
  db = fakeDb({ ...empty, users: baseUsers, tournaments: [tournament], teams: [{ id: TM, name: 'Kings', sport_id: SPORT, deleted_at: null, is_public: true, join_code: 'KNG' }],
    team_members: [...vices, { id: 'w-cap', team_id: TM, user_id: CAP, role: 'captain' }], tournament_entries: [{ id: 'e1', tournament_id: T, team_id: TM, status: 'approved' }] }, { maxRows: 1000 });
  const r = await run(bulkPlayers, ORG, { text: 'Pat, +919800000004', apply: true }, { id: TM });
  expect(r.statusCode).toBe(200);
  expect(r.body.requested).toBe(1);
  const told = notes.find((n) => n.type === 'team_join_requested')!;
  expect(told.ids).toHaveLength(1101);
  expect(told.ids).toContain(CAP);
});

test('my invitations: entry invitations of a team I co-captain past my first 1000 captain rows, and every waiting one of mine', async () => {
  const { teams, members } = teamsOf(VICE, 'vice_captain');
  const officialAsks = Array.from({ length: 1100 }, (_, i) => ({ id: `dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, '0')}`, kind: 'official', tournament_id: T, user_id: VICE, team_id: null, role: 'referee', invited_by: ORG, status: 'pending', options: null, created_at: `2026-12-18T00:00:${String(i % 60).padStart(2, '0')}Z` }));
  db = fakeDb({ ...empty, users: baseUsers, tournaments: [tournament], teams, team_members: members,
    tournament_invites: [...officialAsks, { id: id(903), kind: 'entry', tournament_id: T, user_id: CAP, team_id: tid(HIT), invited_by: ORG, status: 'pending', options: null, created_at: '2026-12-19T00:00:00Z' }] }, { maxRows: 1000 });
  const r = await run(listMyInvites, VICE);
  expect(r.statusCode).toBe(200);
  expect(r.body.invites).toHaveLength(1101);
  expect(r.body.invites).toContainEqual(expect.objectContaining({ id: id(903), kind: 'entry', team: { id: tid(HIT), name: `Old team ${HIT}` } }));
});

test('a tournament’s invitations: every waiting one (organiser view)', async () => {
  const asks = Array.from({ length: 1200 }, (_, i) => ({ id: `eeeeeeee-eeee-4eee-8eee-${String(i).padStart(12, '0')}`, kind: 'official', tournament_id: T, user_id: PAT, team_id: null, role: 'referee', invited_by: ORG, status: 'pending', options: null, created_at: '2026-12-18T00:00:00Z' }));
  db = fakeDb({ ...empty, users: baseUsers, tournaments: [tournament], tournament_invites: asks }, { maxRows: 1000 });
  const r = await run(listTournamentInvites, ORG);
  expect(r.statusCode).toBe(200);
  expect(r.body.invites).toHaveLength(1200);
});

test('a team’s managers: its captain is found past 1000 co-captain rows (the entry invitation goes to the captain)', async () => {
  const TM = tid(8);
  const vices = Array.from({ length: 1100 }, (_, i) => ({ id: `v${String(i).padStart(5, '0')}`, team_id: TM, user_id: `cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, '0')}`, role: 'vice_captain' }));
  db = fakeDb({ ...empty, team_members: [...vices, { id: 'w-cap', team_id: TM, user_id: CAP, role: 'captain' }] }, { maxRows: 1000 });
  const mg = await teamManagers(TM);
  expect(mg.captain).toBe(CAP);
  expect(mg.all).toHaveLength(1101);
});

test('confirm-fit replay: an ask answered past 1000 accepted asks counts as answered', async () => {
  const done = Array.from({ length: 1100 }, (_, i) => ({ id: `ffffffff-ffff-4fff-8fff-${String(i).padStart(12, '0')}`, kind: 'eligibility', tournament_id: T, user_id: PAT, invited_by: ORG, status: 'accepted',
    options: { replay: 'players', user_ids: i === 1099 ? [STRANGER, PAT] : [PAT, `x${i}`] } }));
  db = fakeDb({ ...empty, tournament_invites: done }, { maxRows: 1000 });
  expect(await unanswered(T, [PAT], ORG, [PAT, STRANGER])).toEqual([]);
  expect(await unanswered(T, [PAT], ORG, [PAT, VICE])).toEqual([PAT]); // control: never answered for this pair
});

test('a doubles event: everyone looking for a partner is shown (past 1000 people)', async () => {
  const D = id(11);
  const people = Array.from({ length: 1100 }, (_, i) => user(`99999999-9999-4999-8999-${String(i).padStart(12, '0')}`, `P${i}`, 50));
  const open = people.map((p, i) => ({ id: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`, tournament_id: D, inviter_id: p.id, invitee_id: null, entry_id: null, status: 'open', note: null, created_at: '2026-12-18T00:00:00Z' }));
  db = fakeDb({ ...empty, users: [...baseUsers, ...people], tournaments: [{ ...tournament, id: D, entry_kind: 'doubles' }], tournament_pair_invites: open }, { maxRows: 1000 });
  const r = await run(getPairs, ORG, {}, { id: D });
  expect(r.statusCode).toBe(200);
  expect(r.body.looking).toHaveLength(1100);
  expect(r.body.looking.every((l: { user: unknown }) => l.user)).toBe(true);
});

test('related entries: every other event’s team is named (past 1000 teams)', async () => {
  const P = id(12); const E0 = id(13); const PT = tid(9000);
  const sibs = Array.from({ length: 1001 }, (_, i) => ({ ...tournament, id: `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`, parent_id: P, event_label: `Event ${i}`, entry_kind: 'doubles' }));
  const teams = sibs.map((s, i) => ({ id: tid(i), name: `Pair ${i}`, sport_id: SPORT, deleted_at: null }));
  db = fakeDb({ ...empty, users: baseUsers, tournaments: [{ ...tournament, id: E0, parent_id: P, entry_kind: 'doubles' }, ...sibs], teams: [{ id: PT, name: 'Pair here', sport_id: SPORT, deleted_at: null }, ...teams],
    team_members: [{ id: 'pt-a', team_id: PT, user_id: PAT, role: 'captain' }, ...teams.map((t, i) => ({ id: `q${String(i).padStart(5, '0')}`, team_id: t.id, user_id: PAT, role: 'captain' }))],
    tournament_entries: [{ id: 'own', tournament_id: E0, team_id: PT, status: 'approved' }, ...sibs.map((s, i) => ({ id: `en${String(i).padStart(5, '0')}`, tournament_id: s.id, team_id: tid(i), status: 'approved' }))] }, { maxRows: 1000 });
  const r = await run(relatedEntries, ORG, {}, { id: E0, teamId: PT });
  expect(r.statusCode).toBe(200);
  expect(r.body.others).toHaveLength(1001);
  expect(r.body.others.every((o: { team_name: string | null }) => o.team_name && o.team_name.startsWith('Pair '))).toBe(true);
});
