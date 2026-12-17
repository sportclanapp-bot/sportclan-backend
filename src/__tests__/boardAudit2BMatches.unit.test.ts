/**
 * Board audit round 2 (class sweep) · match gates: a failed read never completes or abandons a match, unlocks its
 * rules, seats a player as their own umpire, or decides over a next round already started.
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
let mockSlug = 'chess';
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's', slug: mockSlug, is_active: true, allows_draw: true })) }));
jest.mock('../controllers/tournaments.controller', () => ({ ...jest.requireActual('../controllers/tournaments.controller'), advanceTournamentWinner: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { completeMatch, abandonMatch, updateMatch, setMatchOfficials } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';

const id = (n: number) => `e4e4e4e4-e4e4-4e4e-8e4e-${String(n).padStart(12, '0')}`;
const M = id(1); const ME = id(2); const NEXT = id(3); const P = id(4); const T = id(5); const A = id(10); const B = id(11);
const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
const failWhen = (table: string, when: (q: Q) => boolean = () => true) => ({ fail: (t: string, op: string, q: Q) => (t === table && op === 'select' && when(q) ? boom : null) });

const run = async (fn: any, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: ME, params: { id: M }, query: {}, body, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const match = (o: object = {}) => ({ id: M, sport_id: 's', tournament_id: null, status: 'live', created_by: ME, umpire_id: null, scorer_id: null, is_ranked: false, round: null, group_label: null, bracket: null, next_match_id: null, next_slot: null, loser_next_match_id: null, winner_team_id: null, team_a_id: A, team_b_id: B, team_a_name: 'A', team_b_name: 'B', score_summary: {}, format: null, overs: null, rules: {}, voided_at: null, toss_choice: null, scheduled_at: '2026-12-01T10:00:00Z', ...o });
const seed = (o: object = {}, tables: Record<string, any[]> = {}, opts = {}) => fakeDb({
  matches: [match(o)], match_events: [], match_participants: [], match_scoring_leases: [], teams: [{ id: A, name: 'A' }, { id: B, name: 'B' }], team_members: [], users: [{ id: ME, name: 'Me' }, { id: P, name: 'Pia' }], tournament_changes: [], match_officials: [], ...tables,
}, opts);
const row = (mid = M) => db.t('matches').find((x) => x.id === mid)!;
const matchWrites = () => db.log.filter((l) => l.table === 'matches' && l.op !== 'select');
const whiteWins = [{ id: 'e1', match_id: M, event_type: 'result', payload: { winner: 'white' }, clock_seconds: null, period: null, created_at: '2026-12-01T10:01:00Z' }];

describe('completeMatch: the score is read strictly', () => {
  beforeEach(() => { mockSlug = 'chess'; });
  test('control: completes', async () => {
    db = seed({}, { match_events: whiteWins });
    expect((await run(completeMatch, { winner_team_id: A })).statusCode).toBe(200);
  });
  test('a failed events read is a 5xx and the match is not completed', async () => {
    db = seed({}, { match_events: whiteWins }, failWhen('match_events', (q) => !!q.cols?.startsWith('event_type, payload')));
    expect((await run(completeMatch, { winner_team_id: A })).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().status).toBe('live');
    expect(matchWrites()).toEqual([]);
  });
});

describe('abandonMatch: a decided match is not wiped', () => {
  beforeEach(() => { mockSlug = 'chess'; });
  test('control: decided is refused, undecided is abandoned', async () => {
    db = seed({}, { match_events: whiteWins });
    expect((await run(abandonMatch)).body.code).toBe('MATCH_DECIDED');
    db = seed();
    await run(abandonMatch);
    expect(row().status).toBe('abandoned');
  });
  test('a failed events read is never "not decided"', async () => {
    db = seed({}, { match_events: whiteWins }, failWhen('match_events'));
    expect((await run(abandonMatch)).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().status).toBe('live');
  });
  // round 2 (the site sweep): the decided check's own reads — the match (staleOutcomeOf) and its line-up
  test('a failed read of the match for the decided check is never "not decided"', async () => {
    db = seed({}, { match_events: whiteWins }, failWhen('matches', (q) => q.cols === 'id, sport_id, rules, format, overs, toss_choice, score_summary'));
    expect((await run(abandonMatch)).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().status).toBe('live');
  });
  test('a failed line-up read for the decided check is a 5xx, nothing abandoned', async () => {
    db = seed({}, { match_events: whiteWins }, failWhen('match_participants', (q) => q.cols === 'team_side'));
    expect((await run(abandonMatch)).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().status).toBe('live');
  });
  const held = [{ match_id: M, user_id: P, device_id: 'other', heartbeat_at: new Date().toISOString() }];
  test('control: another phone holds the pad → 409', async () => {
    db = seed({}, { match_scoring_leases: held, scoring_leases: held });
    expect((await run(abandonMatch)).statusCode).toBe(409);
  });
  test('a failed lease read is never "no lease"', async () => {
    db = seed({}, { match_scoring_leases: held, scoring_leases: held }, { fail: (t: string, op: string) => (/lease/.test(t) && op === 'select' ? boom : null) });
    expect((await run(abandonMatch)).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().status).toBe('live');
  });
});

describe('abandonMatch in a knockout', () => {
  beforeEach(() => { mockSlug = 'football'; });
  const ko = (child: string, opts = {}) => fakeDb({
    tournaments: [{ id: T, format: 'knockout', settings: {} }],
    matches: [match({ tournament_id: T, status: 'scheduled', round: 1, next_match_id: NEXT, next_slot: 'A' }), match({ id: NEXT, tournament_id: T, status: child, round: 2 })],
    match_events: [], match_participants: [], match_scoring_leases: [], teams: [], tournament_changes: [],
  }, opts);
  test('control: a started next round refuses', async () => {
    db = ko('live');
    expect((await run(abandonMatch, { advancing_team_id: A })).statusCode).toBe(409);
  });
  test('a failed format read is never "not a knockout" (no walkover team asked)', async () => {
    db = ko('scheduled', failWhen('tournaments', (q) => q.cols === 'format'));
    expect((await run(abandonMatch)).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().status).toBe('scheduled');
  });
  test('a failed next-round status read writes no walkover', async () => {
    db = ko('live', failWhen('matches', (q) => q.cols === 'status'));
    expect((await run(abandonMatch, { advancing_team_id: A })).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().status).toBe('scheduled');
    expect(matchWrites()).toEqual([]);
  });
});

describe('decideMatch: the next round', () => {
  beforeEach(() => { mockSlug = 'chess'; });
  const ko = (o: object, opts = {}) => fakeDb({
    tournaments: [{ id: T, format: 'knockout', settings: {} }],
    matches: [match({ tournament_id: T, round: 1, next_match_id: NEXT, next_slot: 'A', ...o }), match({ id: NEXT, tournament_id: T, status: 'live', round: 2 })],
    match_events: [], match_participants: [], match_scoring_leases: [], teams: [{ id: A, name: 'A' }, { id: B, name: 'B' }], tournament_changes: [],
  }, opts);
  const award = { decision: 'awarded', reason: 'no-show', winner_side: 'A' };
  const replay = { decision: 'replay', reason: 'flooded' };
  test('control: both are refused once the next round started', async () => {
    db = ko({});
    expect((await run(decideMatch, award)).statusCode).toBe(409);
    db = ko({ status: 'abandoned', winner_team_id: A });
    expect((await run(decideMatch, replay)).body.code).toBe('NEXT_ROUND_STARTED');
  });
  test('award: a failed next-round read writes nothing', async () => {
    db = ko({}, failWhen('matches', (q) => q.cols === 'status'));
    expect((await run(decideMatch, award)).statusCode).toBeGreaterThanOrEqual(500);
    expect(matchWrites()).toEqual([]);
  });
  test('replay: a failed next-round read writes nothing', async () => {
    db = ko({ status: 'abandoned', winner_team_id: A }, failWhen('matches', (q) => q.cols === 'id, status, team_a_id, team_b_id'));
    expect((await run(decideMatch, replay)).statusCode).toBeGreaterThanOrEqual(500);
    expect(matchWrites()).toEqual([]);
  });
});

describe('updateMatch: RULES_LOCKED', () => {
  beforeEach(() => { mockSlug = 'cricket'; });
  const scored = [{ id: 'e1', match_id: M, event_type: 'score', payload: {} }];
  const cricket = { status: 'scheduled', format: 'T20', overs: 20 };
  test('control: a scheduled match with a ball scored is locked', async () => {
    db = seed(cricket, { match_events: scored });
    expect((await run(updateMatch, { overs: 10 })).body.code).toBe('RULES_LOCKED');
  });
  test('a failed count never unlocks the rules', async () => {
    db = seed(cricket, { match_events: scored }, failWhen('match_events'));
    expect((await run(updateMatch, { overs: 10 })).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().overs).toBe(20);
  });
});

describe('setMatchOfficials: a player is not their own ranked match’s umpire', () => {
  beforeEach(() => { mockSlug = 'chess'; });
  const ranked = { status: 'scheduled', is_ranked: true, team_a_id: null, team_b_id: null };
  const parts = [{ match_id: M, user_id: P, team_side: 'A' }];
  test('control: refused', async () => {
    db = seed(ranked, { match_participants: parts });
    expect((await run(setMatchOfficials, { umpire_id: P })).body.code).toBe('UMPIRE_IS_PLAYER');
  });
  test('a failed line-up read never seats them', async () => {
    db = seed(ranked, { match_participants: parts }, failWhen('match_participants'));
    expect((await run(setMatchOfficials, { umpire_id: P })).statusCode).toBeGreaterThanOrEqual(500);
    expect(row().umpire_id).toBeNull();
  });
});
