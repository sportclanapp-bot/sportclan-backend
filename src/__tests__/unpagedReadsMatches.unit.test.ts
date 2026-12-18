/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): matches.controller — a match's line-up (Oct 2026: players_needed
 * has no top), its ratings, a player's joined matches, a correction's rating rows. The fake database answers 1000 rows
 * a request, as PostgREST does; each test puts the deciding row past the 1000th. Test names carry the read's id
 * (UR-nnn): its mutant puts that one read back unpaged and the test fails.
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
import {
  listOpenMatches, joinOpenMatch, abandonMatch, getMatch, addParticipants, answerUmpireOffer, selfAssignUmpire,
  setMatchOfficials, startCorrection,
} from '../controllers/matches.controller';

const U = '00000000-0000-4000-8000-0000000e0001';
const P = '00000000-0000-4000-8000-0000000e0003'; // the 1,100th player, where a real id is checked
const M = '00000000-0000-4000-8000-0000000d0001';
const CRICKET = '00000000-0000-4000-8000-0000000c0001';
const GENERIC = '00000000-0000-4000-8000-0000000c0002';
const FOOTBALL = '00000000-0000-4000-8000-0000000c0003';
const S = many(11, (k) => `00000000-0000-4000-8000-0000000f00${String(k).padStart(2, '0')}`); // UR-042's sports (the sports list is cached once a file)
const sports = [
  ...S.map((id, k) => ({ id, slug: `zz${k}`, name: `Zz${k}`, is_active: true })),
  { id: CRICKET, slug: 'cricket', name: 'Cricket', is_active: true },
  { id: GENERIC, slug: 'zzgeneric', name: 'Zz', is_active: true },
  { id: FOOTBALL, slug: 'football', name: 'Football', is_active: true },
];
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb({ sports, ...seed }, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const future = (i: number) => new Date(Date.UTC(2030, 0, 1) + i * 60000).toISOString();
/** N-1 players, then P (the 1,100th) on side `pSide`. */
const lineupWithP = (pSide = 'A', role: (i: number) => string | null = () => null) =>
  [...many(N - 1, (i) => ({ id: uid('mp', i), match_id: M, user_id: uid('u', i), team_side: 'A', role: role(i) })), { id: 'mp-p', match_id: M, user_id: P, team_side: pSide, role: null }];

test('UR-040 suggested open matches leave out all 1,100 I already joined', async () => {
  const open = (i: number) => ({ id: uid('m', i), is_open: true, status: 'scheduled', scheduled_at: future(i), created_by: 'creator', players_needed: 2, sport_id: GENERIC, city_id: null, is_test_seed: false });
  db({
    matches: [{ ...open(-1), id: 'm-free' }, ...many(N, open)],
    // The joined rows in reverse: the earliest joined matches are the rows past the 1000th.
    match_participants: many(N, (i) => ({ id: uid('mp', i), user_id: U, match_id: uid('m', LAST - i), match: { id: uid('m', LAST - i), status: 'scheduled', is_open: true, scheduled_at: future(LAST - i) } })),
    users: [{ id: U }], user_sports: [], user_sport_profiles: [], user_blocks: [],
  });
  const res = mockRes();
  await listOpenMatches(req(U), res);
  expect(res.body.matches.map((m: { id: string }) => m.id)).toEqual(['m-free']);
});

test('UR-041 a suggested match with a blocked player in it (rows past the 1000th) is left out', async () => {
  const blockedUsers = many(11, (i) => uid('b', i));
  db({
    matches: [{ id: 'm-free', is_open: true, status: 'scheduled', scheduled_at: future(-5), created_by: 'creator', players_needed: 2, sport_id: GENERIC, city_id: null, is_test_seed: false },
      ...many(100, (i) => ({ id: uid('m', i), is_open: true, status: 'scheduled', scheduled_at: future(i), created_by: 'creator', players_needed: 2, sport_id: GENERIC, city_id: null, is_test_seed: false }))],
    // 11 blocked players in each of the 100 matches: 1,100 rows, the last match's eleven at the end.
    match_participants: many(100, (m) => blockedUsers.map((b, k) => ({ id: `mp-${m}-${k}`, match_id: uid('m', m), user_id: b, match: { id: uid('m', m), status: 'scheduled', is_open: true, scheduled_at: future(m) } }))).flat(),
    user_blocks: blockedUsers.map((b, k) => ({ id: `ub-${k}`, blocker_id: U, blocked_id: b })),
    users: [{ id: U }], user_sports: [], user_sport_profiles: [],
  });
  const res = mockRes();
  await listOpenMatches(req(U), res);
  expect(res.body.matches.map((m: { id: string }) => m.id)).toEqual(['m-free']);
});

test('UR-042 suggestions read every candidate creator\'s rating (1,100 rows): the closest-rated creator comes first', async () => {
  db({
    matches: many(100, (i) => ({ id: uid('m', i), is_open: true, status: 'scheduled', scheduled_at: future(0), created_by: uid('c', i), players_needed: 2, sport_id: S[10], city_id: null, is_test_seed: false })),
    // 100 creators × 11 sports; the match sport's rows (S[10]) are the last 100.
    user_sport_profiles: [
      ...many(10, (k) => many(100, (i) => ({ id: `usp-${k}-${i}`, user_id: uid('c', i), sport_id: S[k], rating: 1000 }))).flat(),
      ...many(100, (i) => ({ id: `usp-10-${i}`, user_id: uid('c', i), sport_id: S[10], rating: i === 99 ? 1000 : 5000 })),
      { id: 'usp-me', user_id: U, sport_id: S[10], rating: 1000 },
    ],
    users: [{ id: U }], user_sports: [{ id: 'us', user_id: U, sport_id: S[10] }], match_participants: [], user_blocks: [],
  });
  const res = mockRes();
  await listOpenMatches(req(U), res);
  expect(res.body.matches[0].id).toBe(uid('m', 99));
});

test('UR-043 joining is refused when I blocked the match\'s 1,100th player', async () => {
  db({
    matches: [{ id: M, join_policy: 'open', status: 'scheduled', created_by: 'creator', is_open: true, players_needed: 5 }],
    match_participants: lineupWithP(),
    user_blocks: [{ id: 'b1', blocker_id: U, blocked_id: P }],
  });
  const res = mockRes();
  await joinOpenMatch(req(U, { id: M }), res);
  expect(res.body.code).toBe('BLOCKED_FROM_MATCH');
});

test('UR-044 abandoning is refused when a five-player side (rows past the 1000th) was all out and the chase is won', async () => {
  db({
    matches: [{ id: M, sport_id: CRICKET, created_by: U, umpire_id: null, scorer_id: null, status: 'live', tournament_id: null, overs: 20, rules: null, format: null, toss_choice: null,
      score_summary: { first_batting_side: 'B', B: { runs: 40, wickets: 4, balls: 30 }, A: { runs: 41, wickets: 0, balls: 12 } } }],
    match_participants: [...many(1000, (i) => ({ id: uid('mpa', i), match_id: M, user_id: uid('a', i), team_side: 'A' })), ...many(5, (i) => ({ id: uid('mpb', i), match_id: M, user_id: uid('b', i), team_side: 'B' }))],
    match_events: [],
  });
  const res = mockRes();
  await abandonMatch(req(U, { id: M }), res);
  expect(res.statusCode).toBe(409);
});

const viewMatch = { id: M, sport_id: GENERIC, created_by: U, status: 'scheduled', tournament_id: null, rules: null, is_ranked: false, umpire_id: null, scorer_id: null, voided_at: null };

test('UR-045 a match page lists all 1,100 players', async () => {
  db({ matches: [viewMatch], match_participants: many(N, (i) => ({ id: uid('mp', i), match_id: M, user_id: uid('u', i), team_side: 'A', user: { id: uid('u', i) } })), match_ratings: [] });
  const res = mockRes();
  await getMatch(req(U, { id: M }), res);
  expect(res.body.participants).toHaveLength(N);
});

test('UR-046 a match page counts all 1,100 ratings', async () => {
  db({ matches: [viewMatch], match_participants: [], match_ratings: many(N, (i) => ({ id: uid('mr', i), match_id: M, rater_id: uid('u', i), match_quality: 4 })) });
  const res = mockRes();
  await getMatch(req(U, { id: M }), res);
  expect(res.body.match.rating_count).toBe(N);
});

test('UR-048 a player already in the line-up (the 1,100th row) stays valid after leaving the team', async () => {
  db({
    matches: [{ ...viewMatch, team_a_id: 'TA', team_b_id: 'TB' }],
    match_participants: lineupWithP('A'),
    users: [{ id: P, deleted_at: null }], team_members: [], user_blocks: [],
  });
  const res = mockRes();
  await addParticipants(req(U, { id: M }, { participants: [{ user_id: P, team_side: 'A' }] }), res);
  expect(res.body.code).not.toBe('NOT_ON_ROSTER');
  expect(res.statusCode).toBe(200);
});

test('UR-050 a football side\'s eleven starters (after 1,089 subs) are counted: a twelfth is refused', async () => {
  const NEW = '00000000-0000-4000-8000-0000000e0005';
  db({
    matches: [{ ...viewMatch, sport_id: FOOTBALL, rules: { players: 11 } }],
    match_participants: [...many(N - 11, (i) => ({ id: uid('mps', i), match_id: M, user_id: uid('s', i), team_side: 'A', role: 'sub' })), ...many(11, (i) => ({ id: uid('mpx', i), match_id: M, user_id: uid('x', i), team_side: 'A', role: null }))],
    users: [{ id: NEW, deleted_at: null }], team_members: [], user_blocks: [],
  });
  const res = mockRes();
  await addParticipants(req(U, { id: M }, { participants: [{ user_id: NEW, team_side: 'A' }] }), res);
  expect(res.statusCode).toBe(409);
  expect(res.body.code).toMatch(/TOO_MANY_STARTERS/);
});

test('UR-051 saving a whole line-up takes out all 1,100 players left out of it', async () => {
  const NEW = '00000000-0000-4000-8000-0000000e0005';
  db({ matches: [viewMatch], match_participants: many(N, (i) => ({ id: uid('mp', i), match_id: M, user_id: uid('u', i), team_side: 'A', role: null })), users: [{ id: NEW, deleted_at: null }], team_members: [], user_blocks: [] });
  const res = mockRes();
  await addParticipants(req(U, { id: M }, { participants: [{ user_id: NEW, team_side: 'A' }], replace: true }), res);
  expect(mockDb.tables.match_participants.filter((p) => p.match_id === M).map((p) => p.user_id)).toEqual([NEW]);
});

const rankedMatch = { ...viewMatch, is_ranked: true, team_a_id: null, team_b_id: null };

test('UR-052 an umpire offer from the ranked match\'s 1,100th player is refused', async () => {
  db({ matches: [{ ...rankedMatch, umpire_offer_by: P }], match_participants: lineupWithP('B'), team_members: [] });
  const res = mockRes();
  await answerUmpireOffer(req(U, { id: M }, { accept: true }), res);
  expect(res.body.code).toBe('UMPIRE_IS_PLAYER');
});

test('UR-053 the ranked match\'s 1,100th player cannot make themselves its umpire', async () => {
  db({ matches: [{ ...rankedMatch, created_by: 'creator' }], match_participants: lineupWithP('B'), team_members: [], user_account_types: [{ id: 'at', user_id: P, account_type: 'umpire' }] });
  const res = mockRes();
  await selfAssignUmpire(req(P, { id: M }), res);
  expect(res.body.code).toBe('UMPIRE_IS_PLAYER');
});

test('UR-054 the ranked match\'s 1,100th player cannot be named its umpire', async () => {
  db({ matches: [rankedMatch], match_participants: lineupWithP('B'), team_members: [], users: [{ id: P, deleted_at: null }] });
  const res = mockRes();
  await setMatchOfficials(req(U, { id: M }, { umpire_id: P }), res);
  expect(res.body.code).toBe('UMPIRE_IS_PLAYER');
});

test('UR-056 a correction keeps all 1,100 rating rows to put back', async () => {
  db({
    tournaments: [{ id: 'T', format: 'league', settings: {}, status: 'live', parent_id: null }],
    matches: [{ ...viewMatch, tournament_id: 'T', status: 'completed', completed_at: new Date().toISOString(), updated_at: new Date().toISOString(), score_summary: {}, next_match_id: null }],
    rating_history: many(N, (i) => ({ id: uid('rh', i), match_id: M, user_id: uid('u', i), delta: 1 })),
    match_events: [], tournament_changes: [],
  });
  const res = mockRes();
  await startCorrection(req(U, { id: M }, { reason: 'wrong score' }), res);
  const change = mockDb.tables.tournament_changes.find((c) => c.kind === 'result_correction');
  expect(change?.before.rating_history).toHaveLength(N);
});
