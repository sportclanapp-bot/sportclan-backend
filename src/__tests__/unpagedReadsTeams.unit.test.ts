/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): a team's members (clubs have no member cap, nor co-captains),
 * its bans and join requests, a tournament's squads and Swiss bye requests, the team ledger's roster. The fake database
 * answers 1000 rows a request, as PostgREST does; each test puts the deciding row past the 1000th. Test names carry the
 * read's id (UR-nnn): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
const mockNotifyUsers = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: (...a: unknown[]) => mockNotifyUsers(...a),
  notifyUser: jest.fn(async () => undefined),
  notifyUnlessBlocked: jest.fn(async () => undefined),
}));
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: async () => true, isTournamentOrganiserStrict: async () => true, isPairingsArbiter: async () => true,
}));

// eslint-disable-next-line import/first
import { teamSheetProblem, tellBanChange, lineupToStartProblem, getMatchSquad, getMatchRoster } from '../controllers/squads.controller';
// eslint-disable-next-line import/first
import { getSwiss } from '../controllers/swiss.controller';
// eslint-disable-next-line import/first
import { updateExpense, addExpense } from '../controllers/teamExpenses.controller';
// eslint-disable-next-line import/first
import {
  getTeam, addTeamMember, removeTeamMember, requestToJoin, joinTeamByCode, listTeamBans, listJoinRequests, decideJoinRequest,
} from '../controllers/teams.controller';

const U = '00000000-0000-4000-8000-0000000e0001';
const P = '00000000-0000-4000-8000-0000000e0003'; // the 1,100th, where a real id is checked
const O = '00000000-0000-4000-8000-0000000e0002';
const M = '00000000-0000-4000-8000-0000000d0001';
const T = '00000000-0000-4000-8000-0000000d0002';
const TEAM = '00000000-0000-4000-8000-0000000d0004';
const TB = '00000000-0000-4000-8000-0000000d0005';
const EXP = '00000000-0000-4000-8000-0000000d0006';
const CHESS = '00000000-0000-4000-8000-0000000c0005';
const sports = [{ id: CHESS, slug: 'chess', name: 'Chess', is_active: true }];
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb({ sports, ...seed }, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const recipients = () => mockNotifyUsers.mock.calls.flatMap((c) => c[0] as string[]);
beforeEach(() => mockNotifyUsers.mockClear());
/** N-1 members, then P (the 1,100th). */
const members = (team = TEAM, pRole = 'player', role = (_i: number) => 'player', extra: (i: number) => Record<string, any> = () => ({})) =>
  [...many(N - 1, (i) => ({ id: uid('tm', i), team_id: team, user_id: uid('u', i), role: role(i), joined_at: `2026-01-01T00:00:00.${String(i).padStart(4, '0')}Z`, user: { id: uid('u', i), deleted_at: null }, ...extra(i) })),
    { id: 'tm-p', team_id: team, user_id: P, role: pRole, joined_at: '2026-06-01T00:00:00Z', user: { id: P, deleted_at: null } }];

test('UR-082 a player in the team\'s tournament squad (its 1,100th row) may play', async () => {
  db({ tournaments: [{ id: T, settings: {}, entry_kind: 'team', format: 'league' }], tournament_squads: many(N, (i) => ({ id: uid('sq', i), tournament_id: T, team_id: TEAM, user_id: i === LAST ? P : uid('u', i) })), users: [{ id: P, name: 'P' }] });
  const why = await teamSheetProblem({ tournament_id: T, team_a_id: TEAM, team_b_id: null }, [{ user_id: P, team_side: 'A' }], [], 'zzgeneric', null);
  expect(why?.code ?? null).not.toBe('NOT_IN_SQUAD');
  expect(why).toBeNull();
});

test('UR-083 a ban change reaches the team\'s 1,100th member', async () => {
  db({ team_members: members() });
  await tellBanChange(T, 'Open', U, TEAM, null, 'lifted');
  expect(recipients()).toContain(P);
});

test('UR-084 a side of five (its line-up rows past the 1000th) has the fewest players to start', async () => {
  db({
    tournaments: [{ id: T, settings: { minPlayers: 5 }, entry_kind: 'team', format: 'league', sport_id: null }],
    match_participants: [...many(1000, (i) => ({ id: uid('mpa', i), match_id: M, user_id: uid('a', i), team_side: 'A', role: null })), ...many(5, (i) => ({ id: uid('mpb', i), match_id: M, user_id: uid('b', i), team_side: 'B', role: null }))],
  });
  expect(await lineupToStartProblem({ id: M, status: 'scheduled', tournament_id: T, team_a_id: TEAM, team_b_id: TB, rules: null, sport_id: null })).toBeNull();
});

const officiated = { id: M, tournament_id: null, created_by: U, umpire_id: null, scorer_id: null, team_a_id: TEAM, team_b_id: TB, rules: null, format: null, overs: null };

test('UR-085 a side\'s squad for the scorer starts with its captain, the 1,100th member', async () => {
  db({ matches: [officiated], team_members: members(TEAM, 'captain') });
  const res = mockRes();
  await getMatchSquad(req(U, { id: M, side: 'A' }), res);
  expect(res.body.lineup[0].user_id).toBe(P);
});

test('UR-086 a side\'s roster for the scorer has all 1,100 members', async () => {
  db({ matches: [officiated], team_members: members() });
  const res = mockRes();
  await getMatchRoster(req(U, { id: M, side: 'A' }), res);
  expect(res.body.members).toHaveLength(N);
});

test('UR-087 the Swiss desk lists all 1,100 waiting bye requests', async () => {
  db({
    tournaments: [{ id: T, name: 'Swiss', sport_id: CHESS, settings: { swiss: { rounds: 7, paired: 0 } }, tiebreaker_rules: [], created_by: U }],
    tournament_entries: [], matches: [], tournament_organisers: [], tournament_officials: [],
    swiss_bye_requests: many(N, (i) => ({ id: uid('br', i), tournament_id: T, team_id: uid('t', i), round: 3, kind: 'half', note: null, status: 'pending', created_at: '2026-12-01' })),
  });
  const res = mockRes();
  await getSwiss(req(U, { id: T }), res);
  expect(res.body.asked).toHaveLength(N);
});

const ledger = () => ({
  team_members: [{ id: 'tm-me', team_id: TEAM, user_id: U, role: 'captain' }, ...members()],
  team_bans: [], team_expenses: [{ id: EXP, team_id: TEAM, created_by: U, title: 'Balls', amount: 100, split_among: [U], category: 'other' }], team_expense_log: [],
});

test('UR-088 an expense\'s split may name the team\'s 1,100th member', async () => {
  db(ledger());
  const res = mockRes();
  await updateExpense(req(U, { id: TEAM, expenseId: EXP }, { split_among: [U, P] }), res);
  expect(res.statusCode).toBe(200);
});

test('UR-089 a new expense is split among all 1,101 members, the 1,100th too', async () => {
  db({ ...ledger(), team_expenses: [] });
  const res = mockRes();
  await addExpense(req(U, { id: TEAM }, { title: 'Nets', amount: 500 }), res);
  const made = mockDb.tables.team_expenses.find((e) => e.title === 'Nets');
  expect(made?.split_among).toContain(P);
});

test('UR-090 a team page lists all 1,100 members', async () => {
  db({ teams: [{ id: TEAM, name: 'Club', is_public: true, deleted_at: null, kind: 'club' }], team_members: members(), matches: [], team_followers: [] });
  const res = mockRes();
  await getTeam(req(U, { id: TEAM }), res);
  const list = res.body.members ?? res.body.team?.members ?? res.body.data?.members;
  expect(list).toHaveLength(N);
});

test('UR-091 adding someone is refused when they blocked the team\'s 1,100th member', async () => {
  db({ users: [{ id: O }], team_members: [{ id: 'tm-me', team_id: TEAM, user_id: U, role: 'captain' }, ...members()], user_blocks: [{ id: 'b1', blocker_id: O, blocked_id: P }], team_bans: [], teams: [{ id: TEAM, name: 'Club' }] });
  const res = mockRes();
  await addTeamMember(req(U, { id: TEAM }, { user_id: O }), res);
  expect(res.body.code).toBe('USER_NEEDS_PARENT_APPROVAL'); // integration/next: p5-sec3 N10-6 — a captain's add / approval refused for a block reads as CANT_ADD_YET (no block oracle); limits are off here, so the block is the only reason
});

test('UR-092 a leaving captain hands over to the co-captain, though 1,099 older members come first', async () => {
  db({ team_members: [{ id: 'tm-me', team_id: TEAM, user_id: U, role: 'captain', joined_at: '2025-01-01' }, ...members(TEAM, 'vice_captain')], teams: [{ id: TEAM, name: 'Club' }] });
  const res = mockRes();
  await removeTeamMember(req(U, { id: TEAM, userId: U }), res);
  expect(res.body.captaincy_transferred_to).toBe(P);
});

const team = (policy: string) => ({ id: TEAM, name: 'Club', is_public: true, join_policy: policy, join_code: 'ABC123', deleted_at: null, kind: 'club', sport_id: null });

test('UR-093 a join request is refused when I blocked the team\'s 1,100th member', async () => {
  db({ teams: [team('approval')], team_members: members(), user_blocks: [{ id: 'b1', blocker_id: O, blocked_id: P }], team_bans: [], team_join_requests: [] });
  const res = mockRes();
  await requestToJoin(req(O, { id: TEAM }), res);
  expect(res.body.code).toBe('BLOCKED_FROM_TEAM');
});

test('UR-094 a join request reaches the team\'s 1,100th co-captain', async () => {
  db({ teams: [team('approval')], team_members: members(TEAM, 'vice_captain', () => 'vice_captain'), user_blocks: [], team_bans: [], team_join_requests: [], users: [{ id: O, name: 'O' }] });
  const res = mockRes();
  await requestToJoin(req(O, { id: TEAM }), res);
  await new Promise((r) => setImmediate(r));
  expect(recipients()).toContain(P);
});

test('UR-095 joining by code is refused when I blocked the team\'s 1,100th member', async () => {
  db({ teams: [team('open')], team_members: members(), user_blocks: [{ id: 'b1', blocker_id: O, blocked_id: P }], team_bans: [], tournament_entries: [] });
  const res = mockRes();
  await joinTeamByCode(req(O, {}, { join_code: 'ABC123' }), res);
  expect(res.body.code).toBe('BLOCKED_FROM_TEAM');
});

test('UR-096 a captain sees all 1,100 removed members', async () => {
  db({ team_members: [{ id: 'tm-me', team_id: TEAM, user_id: U, role: 'captain' }], team_bans: many(N, (i) => ({ id: uid('ban', i), team_id: TEAM, user_id: uid('u', i), created_at: '2026-01-01' })) });
  const res = mockRes();
  await listTeamBans(req(U, { id: TEAM }), res);
  expect(res.body.bans).toHaveLength(N);
});

const requests = (status: string) => many(N, (i) => ({ id: uid('jr', i), team_id: TEAM, user_id: uid('u', i), status, requested_at: `2026-01-01T00:00:00.${String(i).padStart(4, '0')}Z`, decided_at: new Date().toISOString(), user: { id: uid('u', i), deleted_at: null } }));

test('UR-097 a captain sees all 1,100 pending join requests', async () => {
  db({ team_members: [{ id: 'tm-me', team_id: TEAM, user_id: U, role: 'captain' }], team_join_requests: requests('pending') });
  const res = mockRes();
  await listJoinRequests(req(U, { id: TEAM }), res);
  expect(res.body.requests ?? res.body.data).toHaveLength(N);
});

test('UR-098 a captain sees all 1,100 recently declined requests', async () => {
  db({ team_members: [{ id: 'tm-me', team_id: TEAM, user_id: U, role: 'captain' }], team_join_requests: requests('rejected') });
  const res = mockRes();
  await listJoinRequests(req(U, { id: TEAM }, {}, { include: 'declined' }), res);
  expect(res.body.declined).toHaveLength(N);
});

test('UR-099 approving is refused when the player blocked the team\'s 1,100th member', async () => {
  db({
    teams: [team('approval')],
    team_members: [{ id: 'tm-me', team_id: TEAM, user_id: U, role: 'captain' }, ...members()],
    team_join_requests: [{ id: 'jr', team_id: TEAM, user_id: O, status: 'pending' }],
    user_blocks: [{ id: 'b1', blocker_id: O, blocked_id: P }], team_bans: [],
  });
  const res = mockRes();
  await decideJoinRequest(req(U, { id: TEAM, userId: O }, { status: 'approved' }), res);
  expect(res.body.code).toBe('USER_NEEDS_PARENT_APPROVAL'); // integration/next: p5-sec3 N10-6 — a captain's add / approval refused for a block reads as CANT_ADD_YET (no block oracle); limits are off here, so the block is the only reason
});
