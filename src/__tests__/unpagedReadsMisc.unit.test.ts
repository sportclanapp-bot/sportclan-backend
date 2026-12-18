/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): reads in the smaller controllers — fees, invites, kudos,
 * leaderboard, insights, the weekly digest, announcements, awards, team insights. The fake database answers 1000 rows a
 * request, as PostgREST does; each test puts the deciding row past the 1000th. Test names carry the read's id (UR-nnn,
 * test-plan/phase5-security/UNPAGED_READS.md): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
const mockNotifyUsers = jest.fn(async (..._a: unknown[]) => undefined);
const mockNotifyUser = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: (...a: unknown[]) => mockNotifyUsers(...a),
  notifyUser: (...a: unknown[]) => mockNotifyUser(...a),
  notifyUnlessBlocked: jest.fn(async () => undefined),
}));
const mockAwardCoins = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/coins', () => ({ ...jest.requireActual('../utils/coins'), awardCoins: (...a: unknown[]) => mockAwardCoins(...a) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiserStrict: async () => true }));

// eslint-disable-next-line import/first
import { confirmPaid } from '../controllers/fees.controller';
// eslint-disable-next-line import/first
import { listInvites, sweepExpiredInvites } from '../controllers/invites.controller';
// eslint-disable-next-line import/first
import { sendKudos } from '../controllers/kudos.controller';
// eslint-disable-next-line import/first
import { getLeaderboard } from '../controllers/leaderboard.controller';
// eslint-disable-next-line import/first
import { getUserInsights } from '../controllers/insights.controller';
// eslint-disable-next-line import/first
import { weeklyDigest } from '../controllers/notifications.controller';
// eslint-disable-next-line import/first
import { tournamentAudience } from '../controllers/announcements.controller';
// eslint-disable-next-line import/first
import { placingsFor, getPlacings } from '../controllers/awards.controller';
// eslint-disable-next-line import/first
import { getTeamInsights } from '../controllers/advancedStats.controller';

const U = 'user-me';
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb(seed, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const now = () => new Date().toISOString();
const recipients = () => mockNotifyUsers.mock.calls.flatMap((c) => c[0] as string[]);
beforeEach(() => { mockNotifyUsers.mockClear(); mockNotifyUser.mockClear(); mockAwardCoins.mockClear(); });

test('UR-020 an entry fee confirmation reaches the 1,100th co-captain', async () => {
  db({
    tournament_entries: [{ id: 'e1', tournament_id: 'T', team_id: 'team-1', status: 'approved', fee_paid_at: null, team: { name: 'Club' } }],
    tournaments: [{ id: 'T', name: 'Open', entry_fee: 100 }],
    team_members: many(N, (i) => ({ id: uid('tm', i), team_id: 'team-1', user_id: uid('u', i), role: 'vice_captain' })),
  });
  const res = mockRes();
  await confirmPaid(req(U, { id: 'T', entryId: 'e1' }), res);
  expect(res.body).toEqual({ ok: true });
  expect(recipients()).toContain(lastOf('u'));
});

test('UR-022 the invites badge counts all 1,100 fresh pending invites', async () => {
  db({ invites: many(N, (i) => ({ id: uid('inv', i), sender_id: uid('u', i), receiver_id: U, status: 'pending', created_at: now(), sender: { deleted_at: null } })), user_blocks: [] });
  const res = mockRes();
  await listInvites(req(U), res);
  expect(res.body.pending_count).toBe(N);
});

test('UR-023 the invite sweep expires all 1,100 stale invites', async () => {
  db({ invites: many(N, (i) => ({ id: uid('inv', i), sender_id: uid('u', i), receiver_id: U, status: 'pending', created_at: '2020-01-01T00:00:00Z' })) });
  expect(await sweepExpiredInvites()).toEqual({ expired: N });
  expect(mockDb.tables.invites.filter((r) => r.status === 'pending')).toHaveLength(0);
});

test('UR-024 kudos pay no coins when the week\'s paid kudos is the 1,100th earlier one', async () => {
  const TO = 'user-to';
  db({
    matches: [{ id: 'm-new', status: 'completed', voided_at: null, created_by: U, tournament_id: 'T', is_ranked: true }, ...many(N, (i) => ({ id: uid('m', i), is_ranked: i === LAST }))],
    match_participants: [{ id: 'p1', match_id: 'm-new', user_id: U, team_side: 'A' }, { id: 'p2', match_id: 'm-new', user_id: TO, team_side: 'B' }],
    kudos: many(N, (i) => ({ id: uid('k', i), from_user_id: U, to_user_id: TO, match_id: uid('m', i), created_at: now() })),
    user_blocks: [],
    users: [{ id: U, name: 'Me' }],
  });
  const res = mockRes();
  await sendKudos(req(U, {}, { toUserId: TO, matchId: 'm-new' }), res);
  expect(mockAwardCoins).not.toHaveBeenCalled();
});

test('UR-025 a city leaderboard ranks all 1,100 players of the city', async () => {
  const S = '00000000-0000-4000-8000-00000000a001';
  db({
    sports: [{ id: S, slug: 'zz-sport', name: 'Zz', is_active: true }],
    users: [{ id: U, city_id: 'c1' }, ...many(N, (i) => ({ id: uid('u', i), city_id: 'c1', deleted_at: null, is_test_seed: false }))],
    user_sport_profiles: many(N, (i) => ({ id: uid('usp', i), user_id: uid('u', i), sport_id: S, rating: 1000 + i, matches_played: 1, wins: 1, tu: { is_test_seed: false, deleted_at: null, suspended_at: null } })),
    user_blocks: [],
  });
  const res = mockRes();
  await getLeaderboard(req(U, {}, {}, { scope: 'city', sport_id: S }), res);
  expect(res.body.total).toBe(N);
});

test('UR-021 insights count all 1,100 matches a player played', async () => {
  db({
    users: [{ id: U, deleted_at: null }],
    user_blocks: [],
    match_participants: many(N, (i) => ({ id: uid('mp', i), user_id: U, team_side: 'A', match_id: uid('m', i), match: { id: uid('m', i), status: 'completed', is_ranked: true, winner_team_id: null, team_a_id: null, team_b_id: null, team_a_name: 'A', team_b_name: 'B', tournament_id: null, score_summary: { winner_side: 'A' }, voided_at: null, created_at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z` } })),
    rating_history: [], user_sport_profiles: [],
  });
  const res = mockRes();
  await getUserInsights(req(U, { id: U }), res);
  expect(res.body.totalMatches ?? res.body.insights?.totalMatches).toBe(N);
});

test('UR-067 the weekly digest adds up all 1,100 rating changes of the week', async () => {
  db({ rating_history: many(N, (i) => ({ id: uid('rh', i), user_id: U, delta: 1, created_at: now(), match: { voided_at: null } })), notifications: [], users: [{ id: U }] });
  const res = mockRes();
  await weeklyDigest(req(U), res);
  expect(res.body.stats.rating_change).toBe(N);
});

test('UR-068 the weekly digest counts a like on my 1,100th post', async () => {
  db({
    community_posts: many(N, (i) => ({ id: uid('post', i), author_id: U, deleted_at: null })),
    post_likes: [{ id: 'like-1', post_id: lastOf('post'), created_at: now() }],
    rating_history: [], notifications: [], users: [{ id: U }],
  });
  const res = mockRes();
  await weeklyDigest(req(U), res);
  expect(res.body.stats.posts_liked).toBe(1);
});

test('UR-006 an announcement reaches the 1,100th co-organiser', async () => {
  db({ tournament_entries: [], tournament_organisers: many(N, (i) => ({ id: uid('o', i), tournament_id: 'T', user_id: uid('u', i) })), tournament_officials: [], tournaments: [{ id: 'T', created_by: 'creator' }] });
  expect(await tournamentAudience('T', ['T'])).toContain(lastOf('u'));
});

test('UR-007 an announcement reaches the 1,100th official', async () => {
  db({ tournament_entries: [], tournament_organisers: [], tournament_officials: many(N, (i) => ({ id: uid('o', i), tournament_id: 'T', user_id: uid('u', i), role: 'umpire' })), tournaments: [{ id: 'T', created_by: 'creator' }] });
  expect(await tournamentAudience('T', ['T'])).toContain(lastOf('u'));
});

const ko = (id: string, round: number, a: string, b: string, winner: string, extra: Record<string, any> = {}) =>
  ({ id, tournament_id: 'T', round, team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b, winner_team_id: winner, status: 'completed', group_label: null, third_place: false, voided_at: null, bracket: null, score_summary: {}, ...extra });
const T = { id: 'T', format: 'knockout', status: 'completed', sport_id: null, settings: {} };

test('UR-008 a semi-finalist who withdrew (the 1,100th withdrawal) gets no bronze for a walkover', async () => {
  db({
    matches: [ko('sf1', 1, 'A', 'L', 'A', { result_type: 'walkover' }), ko('sf2', 1, 'B', 'C', 'B'), ko('f', 2, 'A', 'B', 'A')],
    tournament_entries: [...many(N - 1, (i) => ({ id: uid('e', i), tournament_id: 'T', team_id: uid('t', i), status: 'withdrawn' })), { id: 'e-L', tournament_id: 'T', team_id: 'L', status: 'withdrawn' }],
    team_members: [], users: [],
  });
  const p = await placingsFor(T);
  expect(p.map((x) => x.team_id)).not.toContain('L');
});

test('UR-009 the winners\' card lists the 1,100th player of the winning team', async () => {
  db({
    matches: [ko('f', 1, 'A', 'B', 'A')],
    tournament_entries: [],
    team_members: many(N, (i) => ({ id: uid('tm', i), team_id: 'A', user_id: uid('u', i), role: 'player' })),
    users: [{ id: lastOf('u'), name: 'Last', deleted_at: null }], // the others' accounts are gone
  });
  const p = await placingsFor(T);
  expect(p.find((x) => x.team_id === 'A')!.players).toEqual([{ id: lastOf('u'), name: 'Last' }]);
});

test('UR-010 placings are given for all 1,100 events of a tournament', async () => {
  const id = '00000000-0000-4000-8000-00000000b001';
  db({ tournaments: [{ id, name: 'P', is_parent: true, status: 'live', format: 'knockout' }, ...many(N, (i) => ({ id: uid('ev', i), parent_id: id, name: `E${i}`, event_order: i, format: 'knockout', status: 'upcoming' }))], matches: [], tournament_entries: [] });
  const res = mockRes();
  await getPlacings(req(U, { id }), res);
  expect(res.body.events).toHaveLength(N);
});

test('UR-005 team insights credit the 1,100th member\'s runs', async () => {
  const team = '00000000-0000-4000-8000-00000000c001';
  db({
    teams: [{ id: team, name: 'Club', sport_id: 's' }],
    team_members: [{ id: 'tm-me', team_id: team, user_id: U, role: 'captain' }, ...many(N, (i) => ({ id: uid('tm', i), team_id: team, user_id: uid('u', i), role: 'player' }))],
    matches: [{ id: 'm1', team_a_id: team, team_b_id: 'other', team_a_name: 'Club', team_b_name: 'X', status: 'completed', winner_team_id: team, voided_at: null, scheduled_at: '2026-01-01' }],
    innings_stats: [{ id: 'is1', match_id: 'm1', user_id: lastOf('u'), runs: 50, bowling_wickets: 0 }],
    users: [{ id: lastOf('u'), name: 'Last', deleted_at: null }],
  });
  const res = mockRes();
  await getTeamInsights(req(U, { id: team }), res);
  expect(res.body.topScorers.map((s: { userId: string }) => s.userId)).toContain(lastOf('u'));
});
