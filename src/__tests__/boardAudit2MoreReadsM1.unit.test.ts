/**
 * Board audit round 2 (mutation survivors) · matches.controller gates: line-ups, rosters, officials, scored balls,
 * the later bracket matches and the rating snapshot. A failed read is a 5xx and the guarded write does not happen.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  canOfficiateMatch: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true),
  canDefault: jest.fn(async () => true), canGiveWalkover: jest.fn(async () => true),
}));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/matchChat', () => ({ ...jest.requireActual('../utils/matchChat'), syncMatchChatMembers: jest.fn() }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), blockedUserIds: jest.fn(async () => new Set()) }));
let mockSlug = 'football';
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's', slug: mockSlug, is_active: true, allows_draw: true })) }));
jest.mock('../controllers/tournaments.controller', () => ({ ...jest.requireActual('../controllers/tournaments.controller'), advanceTournamentWinner: jest.fn(async () => undefined), recrownAfterVoidChange: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { addParticipants, completeMatch, selfAssignUmpire, setMatchOfficials, startCorrection } from '../controllers/matches.controller';

const id = (n: number) => `a1a1a1a1-a1a1-4a1a-8a1a-${String(n).padStart(12, '0')}`;
const M = id(1); const ME = id(2); const NEXT = id(3); const P = id(4); const T = id(5); const Q2 = id(6); const R = id(7); const TP = id(8); const A = id(10); const B = id(11);
const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
const failWhen = (table: string, when: (q: Q) => boolean = () => true) => ({ fail: (t: string, op: string, q: Q) => (t === table && op === 'select' && when(q) ? boom : null) });
/** Fails the first matching read only: the call site under test, not a later read with the same columns. */
const failFirst = (table: string, cols: string) => { let n = 0; return failWhen(table, (q) => q.cols === cols && n++ === 0); };

const run = async (fn: any, body: object = {}, userId = ME) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: { id: M }, query: {}, body, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const match = (o: object = {}) => ({ id: M, sport_id: 's', tournament_id: null, status: 'scheduled', created_by: ME, umpire_id: null, scorer_id: null, is_ranked: false, round: null, group_label: null, bracket: null, next_match_id: null, next_slot: null, loser_next_match_id: null, winner_team_id: null, team_a_id: null, team_b_id: null, team_a_name: 'A', team_b_name: 'B', score_summary: {}, format: null, overs: null, rules: {}, voided_at: null, toss_choice: null, scheduled_at: '2026-12-01T10:00:00Z', ...o });
const seed = (o: object = {}, tables: Record<string, any[]> = {}, opts = {}) => fakeDb({
  matches: [match(o)], match_events: [], match_participants: [], match_scoring_leases: [], scoring_leases: [], teams: [{ id: A, name: 'A' }, { id: B, name: 'B' }], team_members: [],
  users: [{ id: ME, name: 'Me' }, { id: P, name: 'Pia' }, { id: Q2, name: 'Quin' }, { id: R, name: 'Ravi' }], tournament_changes: [], match_officials: [], user_account_types: [], ...tables,
}, opts);
const row = (mid = M) => db.t('matches').find((x) => x.id === mid)!;
const part = (user_id: string, team_side: string) => ({ match_id: M, user_id, team_side, role: null });
const partIds = () => db.t('match_participants').map((p) => p.user_id);
const add = (user_id: string, team_side = 'A') => ({ participants: [{ user_id, team_side }] });
const refused = (r: { statusCode: number }) => expect(r.statusCode).toBeGreaterThanOrEqual(500);

describe('addParticipants', () => {
  beforeEach(() => { mockSlug = 'football'; });
  const singles = { is_ranked: true };
  const two = [part(ME, 'A'), part(Q2, 'B')];
  test('control: a ranked singles line-up is fixed', async () => {
    db = seed(singles, { match_participants: two });
    expect((await run(addParticipants, add(P))).body.code).toBe('SINGLES_LINEUP_FIXED');
  });
  test('a failed ranked-singles line-up read adds nobody (:2672)', async () => {
    db = seed(singles, { match_participants: two }, failFirst('match_participants', 'user_id, team_side'));
    refused(await run(addParticipants, add(P)));
    expect(partIds()).toEqual([ME, Q2]);
  });
  test('a failed read of the named players is a 5xx, not "player not found" (:2689)', async () => {
    db = seed({}, {}, failWhen('users', (q) => q.cols === 'id, deleted_at'));
    refused(await run(addParticipants, add(P)));
    expect(partIds()).toEqual([]);
  });
  const teams = { team_a_id: A, team_b_id: B };
  test('control: a player outside the team is refused', async () => {
    db = seed(teams);
    expect((await run(addParticipants, add(P))).body.code).toBe('NOT_ON_ROSTER');
  });
  test('a failed team-list read is a 5xx (:2709)', async () => {
    db = seed(teams, { team_members: [{ team_id: A, user_id: P }] }, failWhen('team_members', (q) => q.cols === 'team_id, user_id'));
    refused(await run(addParticipants, add(P)));
    expect(partIds()).toEqual([]);
  });
  test('a failed saved-line-up read (team match) is a 5xx, not "not in that team" (:2711)', async () => {
    db = seed(teams, { match_participants: [part(P, 'A')] }, failFirst('match_participants', 'user_id, team_side, role'));
    refused(await run(addParticipants, add(P)));
  });
  test('a failed doubles line-up read is a 5xx and nobody is added (:2741)', async () => {
    mockSlug = 'badminton';
    db = seed({ rules: { players: 2 } }, { match_participants: [part(ME, 'A'), part(Q2, 'A')] }, failFirst('match_participants', 'user_id, team_side, role'));
    refused(await run(addParticipants, add(P)));
    expect(partIds()).toEqual([ME, Q2]);
  });
  test('control: a football line-up is added to', async () => {
    db = seed({}, { match_participants: [part(ME, 'A')] });
    expect((await run(addParticipants, add(P))).statusCode).toBe(200);
    expect(partIds()).toEqual([ME, P]);
  });
  test('a failed team-sheet line-up read saves nothing (:2756)', async () => {
    db = seed({}, { match_participants: [part(ME, 'A')] }, failFirst('match_participants', 'user_id, team_side, role'));
    refused(await run(addParticipants, add(P)));
    expect(partIds()).toEqual([ME]);
  });
});

describe('the officials', () => {
  beforeEach(() => { mockSlug = 'chess'; });
  const ranked = { is_ranked: true };
  const playing = [part(ME, 'A'), part(Q2, 'B')];
  const roles = { user_account_types: [{ user_id: ME, account_type: 'umpire' }] };
  test('control: a player can’t take their own ranked match', async () => {
    db = seed(ranked, { match_participants: playing, ...roles });
    expect((await run(selfAssignUmpire)).body.code).toBe('UMPIRE_IS_PLAYER');
  });
  test('selfAssignUmpire: a failed line-up read never seats a player (:2944)', async () => {
    db = seed(ranked, { match_participants: playing, ...roles }, failWhen('match_participants', (q) => q.cols === 'user_id'));
    refused(await run(selfAssignUmpire));
    expect(row().umpire_id).toBeNull();
  });
  test('setMatchOfficials: a failed people read is a 5xx, not "not on SportClan" (:3075)', async () => {
    db = seed({}, {}, failWhen('users', (q) => q.cols === 'id, deleted_at'));
    refused(await run(setMatchOfficials, { umpire_id: P }));
    expect(row().umpire_id).toBeNull();
  });
  const seats = { match_officials: [{ id: 'o1', match_id: M, user_id: P, role: 'second_umpire', removed_at: null }] };
  test('control: one seat each', async () => {
    db = seed({}, seats);
    expect((await run(setMatchOfficials, { umpire_id: P })).body.code).toBe('OFFICIAL_TWICE');
  });
  test('setMatchOfficials: a failed seats read never seats them twice (:3099)', async () => {
    db = seed({}, seats, failWhen('match_officials'));
    refused(await run(setMatchOfficials, { umpire_id: P }));
    expect(row().umpire_id).toBeNull();
  });
});

describe('completeMatch: scored balls', () => {
  beforeEach(() => { mockSlug = 'cricket'; });
  const note = { id: 'e1', match_id: M, event_type: 'note', payload: { kind: 'x' }, clock_seconds: null, period: null, created_at: '2026-12-01T10:01:00Z' };
  const level = { tournament_id: T, status: 'live', round: 1, team_a_id: A, team_b_id: B, format: 'T20', overs: 20, score_summary: { A: { runs: 100, score: 100 }, B: { runs: 100, score: 100 } } };
  const ko = { tournaments: [{ id: T, format: 'knockout', settings: {} }], match_events: [note] };
  test('control: a played level knockout needs a super over', async () => {
    db = seed(level, ko);
    expect((await run(completeMatch, { winner_team_id: A })).body.code).toBe('SUPER_OVER_NEEDED');
  });
  test('a level knockout: a failed ball count names no winner (:4018)', async () => {
    db = seed(level, ko, failFirst('match_events', 'id'));
    refused(await run(completeMatch, { winner_team_id: A }));
    expect(row().status).toBe('live');
    expect(row().winner_team_id).toBeNull();
  });
  const casual = { status: 'live', format: 'T20', overs: 20 };
  const typed = { winner_side: 'A', score_summary: { score_only: true, first_batting_side: 'A', A: { runs: 120, wickets: 3, overs: 20 }, B: { runs: 90, wickets: 5, overs: 20 } } };
  test('control: a typed score over scored balls is refused', async () => {
    db = seed(casual, { match_events: [note] });
    expect((await run(completeMatch, typed)).body.code).toBe('SCORE_ONLY_AFTER_BALLS');
  });
  test('a typed score: a failed ball count writes nothing (:4046)', async () => {
    db = seed(casual, { match_events: [note] }, failFirst('match_events', 'id'));
    refused(await run(completeMatch, typed));
    expect(row().status).toBe('live');
    expect(row().score_summary).toEqual({});
  });
  // :4557 sits inside the result patch's best-effort try: the answer stays 200, so only the write is asserted.
  const goal = { id: 'g1', match_id: M, event_type: 'score', payload: { team_side: 'A', points: 1, kind: 'goal' }, clock_seconds: null, period: null, created_at: '2026-12-01T10:01:00Z' };
  const over = { winner_side: 'A', score_summary: { team_b_score: 7 } };
  test('control: with balls on the pad the typed score is not merged', async () => {
    mockSlug = 'football';
    db = seed({ status: 'live' }, { match_events: [goal] });
    expect((await run(completeMatch, over)).statusCode).toBe(200);
    expect(row().score_summary.result).toBeDefined();
    expect(row().score_summary.team_b_score).toBeUndefined();
  });
  test('the result patch: a failed ball count never writes the typed score over play (:4557)', async () => {
    mockSlug = 'football';
    db = seed({ status: 'live' }, { match_events: [goal] }, failFirst('match_events', 'id'));
    await run(completeMatch, over);
    expect(row().score_summary.team_b_score).toBeUndefined();
  });
});

describe('startCorrection: the later matches and the rating snapshot', () => {
  beforeEach(() => { mockSlug = 'football'; });
  const done = { tournament_id: T, status: 'completed', completed_at: new Date().toISOString(), round: 1, team_a_id: A, team_b_id: B, winner_team_id: A, next_match_id: NEXT, next_slot: 'A' };
  const later = (nextStatus: string, thirdStatus: string, opts = {}) => fakeDb({
    tournaments: [{ id: T, format: 'knockout', settings: {} }],
    matches: [
      match(done),
      match({ id: NEXT, tournament_id: T, status: nextStatus, round: 2, team_a_id: A, team_b_id: null }),
      match({ id: TP, tournament_id: T, status: thirdStatus, round: 2, third_place: true, team_a_id: B, team_b_id: null }),
    ],
    match_events: [], match_participants: [], teams: [{ id: A, name: 'A' }, { id: B, name: 'B' }], team_members: [], users: [{ id: ME, name: 'Me' }], tournament_changes: [],
    rating_history: [{ id: 'r1', match_id: M, user_id: P, old_rating: 1200, new_rating: 1210 }],
  }, opts);
  const start = () => run(startCorrection, { reason: 'wrong score' });
  const corrections = () => db.t('tournament_changes').filter((c) => c.kind === 'result_correction');
  test('control: opens, or is refused after a played next / third-place match', async () => {
    db = later('scheduled', 'scheduled');
    expect((await start()).statusCode).toBe(200);
    expect(corrections()).toHaveLength(1);
    db = later('live', 'scheduled');
    expect((await start()).body.code).toBe('NEXT_ROUND_PLAYED');
    db = later('scheduled', 'live');
    expect((await start()).body.code).toBe('NEXT_ROUND_PLAYED');
  });
  test('a failed read of the corrected match opens nothing (:5071)', async () => {
    db = later('live', 'scheduled', failWhen('matches', (q) => !!q.cols?.startsWith('id, tournament_id, group_label, winner_team_id')));
    refused(await start());
    expect(corrections()).toEqual([]);
  });
  test('a failed third-place read opens nothing (:5081)', async () => {
    db = later('scheduled', 'live', failWhen('matches', (q) => q.cols === 'id'));
    refused(await start());
    expect(corrections()).toEqual([]);
  });
  test('a failed next-match read opens nothing (:5086)', async () => {
    db = later('live', 'scheduled', failWhen('matches', (q) => q.cols === 'id, status, team_a_id, team_b_id, voided_at'));
    refused(await start());
    expect(corrections()).toEqual([]);
  });
  test('a failed rating-rows read saves no empty snapshot (:5348)', async () => {
    db = later('scheduled', 'scheduled', failWhen('rating_history'));
    refused(await start());
    expect(corrections()).toEqual([]);
  });
});
