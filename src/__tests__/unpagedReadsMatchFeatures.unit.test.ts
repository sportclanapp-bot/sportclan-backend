/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): a match's line-up and lists (Oct 2026: players_needed has no
 * top, so a match can hold more than 1000 players) in match features, join requests, officials and replacement. The
 * fake database answers 1000 rows a request, as PostgREST does; each test puts the deciding row past the 1000th. Test
 * names carry the read's id (UR-nnn): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: jest.fn(async () => undefined),
  notifyUser: jest.fn(async () => undefined),
  notifyUnlessBlocked: jest.fn(async () => undefined),
}));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: async () => true, isTournamentOrganiserStrict: async () => true }));

// eslint-disable-next-line import/first
import { calculateAndSetMVP, getMatchAvailability, setMatchAvailability, applyDLS, reduceOvers, upsertInningsStats } from '../controllers/matchFeatures.controller';
// eslint-disable-next-line import/first
import { requestToJoinMatch, listMatchJoinRequests, decideMatchJoinRequest } from '../controllers/matchJoinRequests.controller';
// eslint-disable-next-line import/first
import { setMatchAssistants } from '../controllers/matchOfficials.controller';
// eslint-disable-next-line import/first
import { replaceVoidedMatch, replacedMatchIds } from '../controllers/matchReplace.controller';

const U = '00000000-0000-4000-8000-0000000e0001';
const M = '00000000-0000-4000-8000-0000000d0001';
const CRICKET = '00000000-0000-4000-8000-0000000c0001';
const GENERIC = '00000000-0000-4000-8000-0000000c0002';
const sports = [{ id: CRICKET, slug: 'cricket', name: 'Cricket', is_active: true }, { id: GENERIC, slug: 'zzgeneric', name: 'Zz', is_active: true }];
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb({ sports, ...seed }, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const lineup = (count: number, side = (_i: number) => 'A') => many(count, (i) => ({ id: uid('mp', i), match_id: M, user_id: uid('u', i), team_side: side(i) }));
/** A cricket line-up of 1000 on side A, then side B's five — B's rows all past the 1000th. */
const cricketLineup = () => [...many(1000, (i) => ({ id: uid('mpa', i), match_id: M, user_id: uid('a', i), team_side: 'A' })), ...many(5, (i) => ({ id: uid('mpb', i), match_id: M, user_id: uid('b', i), team_side: 'B' }))];

test('UR-027 Player of the Match is the 1,100th player when that side\'s only player won every point', async () => {
  db({
    matches: [{ id: M, sport_id: GENERIC, winner_team_id: null, score_summary: {} }],
    match_events: [{ id: 'ev1', match_id: M, event_type: 'score', payload: { team_side: 'B' }, created_by: U, created_at: '2026-01-01' }],
    match_participants: lineup(N, (i) => (i === LAST ? 'B' : 'A')),
  });
  expect(await calculateAndSetMVP(M)).toBe(lastOf('u'));
});

test('UR-028 a match\'s availability lists all 1,100 answers', async () => {
  db({ match_availability: many(N, (i) => ({ id: uid('av', i), match_id: M, user_id: uid('u', i), status: 'available', user: { id: uid('u', i) } })) });
  const res = mockRes();
  await getMatchAvailability(req(U, { id: M }), res);
  expect(res.body.availability).toHaveLength(N);
});

test('UR-029 the 1,100th player of a match may answer whether they can play', async () => {
  db({ matches: [{ id: M, status: 'scheduled', team_a_id: null, team_b_id: null, umpire_id: null, created_by: 'creator' }], match_participants: lineup(N), match_availability: [], team_members: [] });
  const res = mockRes();
  await setMatchAvailability(req(lastOf('u'), { id: M }, { status: 'maybe' }), res);
  expect(res.statusCode).toBe(200);
});

const cricketMatch = (ss: Record<string, unknown>) => ({ id: M, sport_id: CRICKET, created_by: U, umpire_id: null, scorer_id: null, tournament_id: null, status: 'live', format: null, overs: 20, rules: null, toss_choice: null, score_summary: ss });

test('UR-030 DLS knows a five-player chasing side (its rows past the 1000th) is all out at 4 wickets', async () => {
  db({ matches: [cricketMatch({ first_batting_side: 'A' })], match_participants: cricketLineup() });
  const res = mockRes();
  await applyDLS(req(U, { id: M }, { team1_score: 150, total_overs: 20, team2_overs_remaining: 10, team2_wickets: 6, preview: true }), res);
  expect(res.statusCode).toBe(400);
  expect(res.body.code).toBe('DLS_IMPOSSIBLE');
});

test('UR-031 reducing overs knows a five-player side (its rows past the 1000th) finished its innings at 4 wickets', async () => {
  db({ matches: [cricketMatch({ first_batting_side: 'B', B: { runs: 40, wickets: 4, balls: 30 }, A: { runs: 0, wickets: 0, balls: 0 } })], match_participants: cricketLineup() });
  const res = mockRes();
  await reduceOvers(req(U, { id: M }, { overs: 4 }), res);
  expect(res.statusCode).toBe(400);
  expect(res.body.error).toMatch(/first innings/i);
});

test('UR-032 innings stats for the 1,100th player of the line-up are taken', async () => {
  const P = '00000000-0000-4000-8000-0000000e0004'; // the 1,100th player (a real id: each row is checked)
  db({ matches: [cricketMatch({})], match_participants: [...lineup(N - 1), { id: 'mp-p', match_id: M, user_id: P, team_side: 'B' }], innings_stats: [] });
  const res = mockRes();
  await upsertInningsStats(req(U, { id: M }, { stats: [{ user_id: P, innings_number: 1, runs: 10 }] }), res);
  expect(res.body?.code).not.toBe('NOT_IN_LINEUP');
  expect(res.statusCode).toBe(200);
});

const openMatch = { id: M, created_by: 'creator', status: 'scheduled', is_open: true, players_needed: 5, join_policy: 'approval', tournament_id: null, sport_id: GENERIC };

test('UR-033 a join request is refused when I blocked the match\'s 1,100th player', async () => {
  db({ matches: [openMatch], match_participants: lineup(N), user_blocks: [{ id: 'b1', blocker_id: U, blocked_id: lastOf('u') }], match_join_requests: [] });
  const res = mockRes();
  await requestToJoinMatch(req(U, { id: M }), res);
  expect(res.body.code).toBe('BLOCKED_FROM_MATCH');
});

test('UR-034 the creator sees all 1,100 pending join requests', async () => {
  db({ matches: [{ ...openMatch, created_by: U }], match_join_requests: many(N, (i) => ({ id: uid('jr', i), match_id: M, user_id: uid('u', i), status: 'pending', requested_at: `2026-01-01T00:00:00.${String(i).padStart(4, '0')}Z`, user: { id: uid('u', i), deleted_at: null } })) });
  const res = mockRes();
  await listMatchJoinRequests(req(U, { id: M }), res);
  expect(res.body.requests).toHaveLength(N);
});

test('UR-035 approving is refused when the player blocked the match\'s 1,100th player', async () => {
  const T = '00000000-0000-4000-8000-0000000e0002';
  db({
    matches: [{ ...openMatch, created_by: U }],
    match_join_requests: [{ id: 'jr', match_id: M, user_id: T, status: 'pending' }],
    match_participants: lineup(N),
    user_blocks: [{ id: 'b1', blocker_id: T, blocked_id: lastOf('u') }],
  });
  const res = mockRes();
  await decideMatchJoinRequest(req(U, { id: M, userId: T }, { status: 'approved' }), res);
  expect(res.body.code).toBe('USER_NEEDS_PARENT_APPROVAL'); // integration/next: p5-sec3 N10-6 — a captain's add / approval refused for a block reads as CANT_ADD_YET (no block oracle); limits are off here, so the block is the only reason
});

test('UR-037 the 1,100th player of a ranked match cannot be named its official', async () => {
  const P = '00000000-0000-4000-8000-0000000e0003';
  db({
    matches: [{ id: M, sport_id: CRICKET, created_by: U, tournament_id: null, status: 'scheduled', is_ranked: true, umpire_id: null }],
    match_participants: [...lineup(N - 1), { id: 'mp-p', match_id: M, user_id: P, team_side: 'B' }],
    users: [{ id: P, name: 'P', deleted_at: null }],
    match_officials: [],
  });
  const res = mockRes();
  await setMatchAssistants(req(U, { id: M }, { assignments: [{ role: 'third_umpire', user_id: P }] }), res);
  expect(res.statusCode).toBe(409);
  expect(res.body.code).toMatch(/OFFICIAL/);
});

test('UR-038 a replacement fixture carries all 1,100 players of the voided one', async () => {
  db({
    tournaments: [{ id: 'T', format: 'knockout', settings: {}, status: 'live', parent_id: null }],
    matches: [{ id: M, tournament_id: 'T', voided_at: '2026-12-01', replaced_by: null, next_match_id: null, status: 'completed', team_a_id: 'ta', team_b_id: 'tb', round: 1 }],
    match_participants: lineup(N),
  });
  const res = mockRes();
  await replaceVoidedMatch(req(U, { id: M }), res);
  const copy = mockDb.tables.matches.find((m) => m.id !== M)!;
  expect(copy).toBeTruthy();
  expect(mockDb.tables.match_participants.filter((p) => p.match_id === copy.id)).toHaveLength(N);
});

test('UR-039 all 1,100 replaced fixtures of a tournament are hidden from its bracket', async () => {
  db({ matches: many(N, (i) => ({ id: uid('m', i), tournament_id: 'T', replaced_by: uid('r', i) })) });
  expect((await replacedMatchIds('T')).size).toBe(N);
});
