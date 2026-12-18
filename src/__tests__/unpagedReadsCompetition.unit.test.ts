/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): pair entries, result questions, postponing, scoring, seasons
 * and shuttles — a tournament's events (no cap), its entries, a team's members, a match's line-up and followers. The
 * fake database answers 1000 rows a request, as PostgREST does; each test puts the deciding row past the 1000th. Test
 * names carry the read's id (UR-nnn): its mutant puts that one read back unpaged and the test fails.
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
let mockOrganiser = true;
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: async () => mockOrganiser,
  isTournamentOrganiserStrict: async () => mockOrganiser,
  tournamentOrganiserIds: async () => [],
}));

// eslint-disable-next-line import/first
import { relatedEntries } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { getQuestion } from '../controllers/questions.controller';
// eslint-disable-next-line import/first
import { postponeTournament } from '../controllers/reschedule.controller';
// eslint-disable-next-line import/first
import { recomputeSummary, writeCricketInningsStats, fanoutMatchStart } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { endSeason } from '../controllers/seasons.controller';
// eslint-disable-next-line import/first
import { getShuttles } from '../controllers/shuttles.controller';

const U = '00000000-0000-4000-8000-0000000e0001';
const P = '00000000-0000-4000-8000-0000000e0003';
const M = '00000000-0000-4000-8000-0000000d0001';
const T = '00000000-0000-4000-8000-0000000d0002';
const PARENT = '00000000-0000-4000-8000-0000000d0003';
const TEAM = '00000000-0000-4000-8000-0000000d0004';
const CRICKET = '00000000-0000-4000-8000-0000000c0001';
const BADMINTON = '00000000-0000-4000-8000-0000000c0004';
const sports = [{ id: CRICKET, slug: 'cricket', name: 'Cricket', is_active: true }, { id: BADMINTON, slug: 'badminton', name: 'Badminton', is_active: true }];
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb({ sports, ...seed }, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const recipients = () => mockNotifyUsers.mock.calls.flatMap((c) => c[0] as string[]);
beforeEach(() => { mockNotifyUsers.mockClear(); mockOrganiser = true; });

/** A pair in event T of PARENT, and the same player in each of 1,100 other events (one solo team each). */
const pairSeed = () => ({
  tournaments: [{ id: PARENT, parent_id: null, is_parent: true }, { id: T, parent_id: PARENT, status: 'upcoming', event_label: 'T' },
    ...many(N, (i) => ({ id: uid('ev', i), parent_id: PARENT, status: 'upcoming', event_label: `E${i}` }))],
  tournament_entries: [{ id: 'e-own', tournament_id: T, team_id: TEAM, status: 'approved' }, ...many(N, (i) => ({ id: uid('e', i), tournament_id: uid('ev', i), team_id: uid('t', i), status: 'approved' }))],
  team_members: [{ id: 'tm-own', team_id: TEAM, user_id: P }, ...many(N, (i) => ({ id: uid('tm', i), team_id: uid('t', i), user_id: P }))],
  teams: [],
});

test('UR-069 a player\'s entries in the tournament\'s other events reach the 1,100th event', async () => {
  db(pairSeed());
  const res = mockRes();
  await relatedEntries(req(U, { id: T, teamId: TEAM }), res);
  expect((res.body.others ?? res.body.entries).map((o: { tournament_id: string }) => o.tournament_id)).toContain(lastOf('ev'));
});

test('UR-070 a player\'s entries in other events: all 1,100 entries are read', async () => {
  db(pairSeed());
  const res = mockRes();
  await relatedEntries(req(U, { id: T, teamId: TEAM }), res);
  expect(res.body.others ?? res.body.entries).toHaveLength(N);
});

test('UR-071 a player\'s entries in other events: the player\'s 1,100 teams are all matched', async () => {
  const seed = pairSeed();
  db(seed);
  const res = mockRes();
  await relatedEntries(req(U, { id: T, teamId: TEAM }), res);
  expect((res.body.others ?? res.body.entries).map((o: { entry_id: string }) => o.entry_id)).toContain(lastOf('e'));
});

test('UR-072 a player of the team (its 1,100th member) sees the question on a result', async () => {
  mockOrganiser = false;
  db({
    matches: [{ id: M, tournament_id: T, team_a_id: 'TA', team_b_id: 'TB', status: 'completed', voided_at: null, completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }],
    team_members: many(N, (i) => ({ id: uid('tm', i), team_id: 'TA', user_id: uid('u', i), role: 'player' })),
    tournament_changes: [{ id: 'q1', match_id: M, kind: 'result_question', actor_id: 'x', reason: 'why', before: { team_id: 'TB' }, created_at: '2026-12-01', closed_at: null }],
  });
  const res = mockRes();
  await getQuestion(req(lastOf('u'), { id: M }), res);
  expect(res.body.question?.id).toBe('q1');
});

test('UR-073 postponing tells the players of the 1,100th entered team', async () => {
  db({
    tournaments: [{ id: T, parent_id: null, is_parent: false, status: 'upcoming', start_date: '2027-01-01', end_date: '2027-01-02', registration_deadline: null, settings: {} }],
    matches: [],
    tournament_entries: many(N, (i) => ({ id: uid('e', i), tournament_id: T, team_id: uid('t', i), status: 'approved' })),
    team_members: [{ id: 'tm-last', team_id: lastOf('t'), user_id: P }],
    tournament_changes: [],
  });
  const res = mockRes();
  await postponeTournament(req(U, { id: T }, { days: 2 }), res);
  expect(recipients()).toContain(P);
});

test('UR-074 postponing tells the 1,100th member of an entered team', async () => {
  db({
    tournaments: [{ id: T, parent_id: null, is_parent: false, status: 'upcoming', start_date: '2027-01-01', end_date: '2027-01-02', registration_deadline: null, settings: {} }],
    matches: [],
    tournament_entries: [{ id: 'e1', tournament_id: T, team_id: TEAM, status: 'approved' }],
    team_members: many(N, (i) => ({ id: uid('tm', i), team_id: TEAM, user_id: uid('u', i) })),
    tournament_changes: [],
  });
  const res = mockRes();
  await postponeTournament(req(U, { id: T }, { days: 2 }), res);
  expect(recipients()).toContain(lastOf('u'));
});

test('UR-075 a score update reaches the match\'s 1,100th player', async () => {
  db({ matches: [{ id: M, voided_at: null, sport_id: CRICKET, team_a_name: 'A', team_b_name: 'B' }], notifications: [], match_participants: many(N, (i) => ({ id: uid('mp', i), match_id: M, user_id: uid('u', i) })), match_followers: [] });
  await fanoutMatchStart(M);
  expect(recipients()).toContain(lastOf('u'));
});

test('UR-076 a score update reaches the match\'s 1,100th follower', async () => {
  db({ matches: [{ id: M, voided_at: null, sport_id: CRICKET, team_a_name: 'A', team_b_name: 'B' }], notifications: [], match_participants: [], match_followers: many(N, (i) => ({ id: uid('mf', i), match_id: M, user_id: uid('f', i) })) });
  await fanoutMatchStart(M);
  expect(recipients()).toContain(lastOf('f'));
});

const cricketLineup = () => [...many(1000, (i) => ({ id: uid('mpa', i), match_id: M, user_id: uid('a', i), team_side: 'A' })), ...many(5, (i) => ({ id: uid('mpb', i), match_id: M, user_id: uid('b', i), team_side: 'B' }))];

test('UR-077 the score knows a five-player side (its rows past the 1000th) is all out at 4', async () => {
  db({ matches: [{ id: M, sport_id: CRICKET, score_summary: {}, format: null, overs: 20, rules: null, status: 'live', tournament_id: null }], match_events: [], match_participants: cricketLineup() });
  const s = await recomputeSummary(M, { persist: false, emptyMeansZero: true });
  expect(s?.B?.all_out_at).toBe(4);
});

test('UR-078 a cricket series\' game counts a five-player side (rows past the 1000th) all out at 4', async () => {
  // No batsman ids: the line-up made from play would otherwise fill side B by itself and hide a short read.
  const wicket = (i: number) => ({ id: uid('w', i), match_id: M, event_type: 'wicket', payload: { team_side: 'B', wicket_type: 'bowled' }, created_at: `2026-01-01T00:00:0${i}Z`, clock_seconds: null, period: null });
  const tie = { series: true, win: 'first', rubbers: [{ key: 'G1', label: 'Game 1', players: 1 }, { key: 'G2', label: 'Game 2', players: 1 }, { key: 'G3', label: 'Game 3', players: 1 }] };
  db({
    matches: [{ id: M, sport_id: CRICKET, score_summary: {}, format: null, overs: 20, rules: { tie }, status: 'live', tournament_id: null }],
    match_events: [...many(6, wicket), { id: 'end', match_id: M, event_type: 'note', payload: { kind: 'game_end', winner: 'A', next_first: 'A' }, created_at: '2026-01-01T00:01:00Z', clock_seconds: null, period: null }],
    match_participants: cricketLineup(),
  });
  const s = await recomputeSummary(M, { persist: false });
  expect(s?.rubbers?.[0]?.wicketsB).toBe(4);
});

test('UR-079 rewriting a match\'s innings zeroes all 1,100 old rows no longer in its balls', async () => {
  db({
    matches: [{ id: M, sport_id: CRICKET, team_a_id: null, team_b_id: null }],
    match_events: [{ id: 'b1', match_id: M, event_type: 'ball', payload: { team_side: 'A', batsman_id: 'bat-1', runs: 1 }, created_at: '2026-01-01' }],
    innings_stats: many(N, (i) => ({ id: uid('is', i), match_id: M, user_id: uid('old', i), innings_number: 1, runs: 5 })),
  });
  await writeCricketInningsStats(M);
  expect(mockDb.tables.innings_stats.filter((r) => r.user_id !== 'bat-1' && r.runs !== 0)).toHaveLength(0);
});

test('UR-080 a season\'s end reaches the 1,100th user with a phone', async () => {
  process.env.ADMIN_KEY = 'test-admin-key';
  db({
    seasons: [{ id: 's1', name: 'Season 1', is_active: true, starts_at: '2026-01-01', ends_at: '2026-12-01' }],
    user_sport_profiles: [], season_medals: [],
    push_tokens: many(N, (i) => ({ id: uid('pt', i), user_id: uid('u', i), token: `tok${i}` })),
  });
  const r = req(U);
  r.headers = { 'x-admin-key': 'test-admin-key' };
  const res = mockRes();
  await endSeason(r, res);
  expect(recipients()).toContain(lastOf('u'));
});

test('UR-081 the shuttle count lists all 1,100 events', async () => {
  db({
    tournaments: [{ id: T, is_parent: true, sport: { slug: 'badminton' } }, ...many(N, (i) => ({ id: uid('ev', i), parent_id: T, event_label: `E${i}`, event_order: i }))],
    matches: [], match_events: [],
  });
  const res = mockRes();
  await getShuttles(req(U, { id: T }), res);
  expect(res.body.events).toHaveLength(N);
});
