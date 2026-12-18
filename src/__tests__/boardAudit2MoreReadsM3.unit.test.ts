/**
 * Board audit round 2 (mutation survivors) · scoring, squads, tie orders and util reads: a failed read throws
 * ReadFailed / answers 5xx and the guarded write does not happen.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
let mockOrganiser = true;
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => mockOrganiser), tournamentOrganiserIds: jest.fn(async () => []) }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async () => true) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
let mockSlug = 'football';
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's', slug: mockSlug, is_active: true })) }));
// eslint-disable-next-line import/first
import { validateScoringEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { getSquad, setSquad, getWomenOnCourt, lineupToStartProblem } from '../controllers/squads.controller';
// eslint-disable-next-line import/first
import { setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { checkAndRecordDiscrepancy, checkResultBeforeRecording, recordUnsentPlayForFinalMatch } from '../utils/discrepancy';
// eslint-disable-next-line import/first
import { isKnockoutBracketMatch } from '../utils/knockout';
// eslint-disable-next-line import/first
import { applyRecordDeltas } from '../utils/matchVoid';
// eslint-disable-next-line import/first
import { pendingRankedOpponent } from '../utils/singles';
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';

const id = (n: number) => `c3c3c3c3-c3c3-4c3c-8c3c-${String(n).padStart(12, '0')}`;
const M = id(1); const ME = id(2); const T = id(3); const P1 = id(4); const P2 = id(5); const A = id(10); const B = id(11);
const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
const failWhen = (table: string, when: (q: Q) => boolean = () => true) => ({ fail: (t: string, op: string, q: Q) => (t === table && op === 'select' && when(q) ? boom : null) });

const run = async (fn: any, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: ME, params: { ...params }, query: {}, body, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const match = (o: object = {}) => ({ id: M, sport_id: 's', tournament_id: null, status: 'live', created_by: ME, umpire_id: null, scorer_id: null, is_ranked: false, round: null, group_label: null, team_a_id: A, team_b_id: B, team_a_name: 'A', team_b_name: 'B', winner_team_id: null, score_summary: {}, format: null, overs: null, rules: {}, voided_at: null, tie_toss: null, created_at: '2026-12-01T00:00:00Z', ...o });
const writes = (table?: string) => db.log.filter((l) => l.op !== 'select' && (!table || l.table === table));
const refused = (r: { statusCode: number }) => expect(r.statusCode).toBeGreaterThanOrEqual(500);
const teams = [{ id: A, name: 'A' }, { id: B, name: 'B' }];
beforeEach(() => { mockOrganiser = true; mockSlug = 'football'; });

describe('a chess result names its player', () => {
  const result = { event_type: 'result', payload: { winner: 'white', reason: 'checkmate', player_id: P1 } };
  const seed = (opts = {}) => fakeDb({ matches: [match()], match_events: [], match_participants: [{ match_id: M, user_id: P1, team_side: 'B' }] }, opts);
  beforeEach(() => { mockSlug = 'chess'; });
  test('control: the wrong side is refused', async () => {
    db = seed();
    expect((await validateScoringEvent(M, match() as never, result))?.body.code).toBe('RESULT_PLAYER_WRONG_SIDE');
  });
  test('a failed line-up read never lets it through (scoring:894)', async () => {
    db = seed(failWhen('match_participants', (q) => q.cols === 'team_side'));
    await expect(validateScoringEvent(M, match() as never, result)).rejects.toThrow(ReadFailed);
    expect(writes('match_events')).toEqual([]);
  });
});

describe('squads', () => {
  const seed = (opts = {}) => fakeDb({
    tournaments: [{ id: T, created_by: ME, settings: { v: 1 }, fixtures_generated: false, registration_deadline: null, entry_kind: 'team', format: 'league', sport_id: 's' }],
    tournament_entries: [{ tournament_id: T, team_id: A, status: 'approved' }], teams,
    team_members: [{ team_id: A, user_id: ME, role: 'captain', jersey_number: 1 }],
    users: [{ id: ME, name: 'Me', deleted_at: null }, { id: P1, name: 'Ravi', deleted_at: null }],
    tournament_squads: [{ id: 'sq1', tournament_id: T, team_id: A, user_id: P1, guest_name: null, jersey_number: 7, removed_at: null, created_at: '2026-12-01' }],
    matches: [], match_events: [],
  }, opts);
  const params = { id: T, teamId: A };
  const save = () => run(setSquad, params, { players: [{ user_id: P1, jersey_number: 7 }] });
  test('control: read and saved', async () => {
    db = seed();
    expect((await run(getSquad, params)).statusCode).toBe(200);
    expect((await save()).statusCode).toBe(200);
  });
  test('a failed entry read is a 5xx, not "not in this tournament" (squads:65)', async () => {
    db = seed(failWhen('tournament_entries'));
    refused(await save());
    expect(writes()).toEqual([]);
  });
  test('a failed captain read is a 5xx, not "not the captain" (squads:71)', async () => {
    mockOrganiser = false;
    db = seed(failWhen('team_members', (q) => q.cols === 'role'));
    refused(await save());
    refused(await run(getSquad, params));
    expect(writes()).toEqual([]);
  });
  test('a failed saved-squad read adds no duplicate rows (squads:75)', async () => {
    db = seed(failWhen('tournament_squads', (q) => !!q.cols?.startsWith('id, team_id, user_id, guest_name')));
    refused(await save());
    expect(writes('tournament_squads')).toEqual([]);
    expect(db.t('tournament_squads')).toHaveLength(1);
  });
});

describe('lineupToStartProblem', () => {
  const tie = { tie: { rubbers: [{ key: 's1', label: 'Singles 1', players: 1, a: [1], b: [1] }], win: 'first' } };
  const fixture = { id: M, status: 'scheduled', tournament_id: T, sport_id: 's', rules: tie, team_a_id: A, team_b_id: B, team_a_name: 'A', team_b_name: 'B' };
  const seed = (opts = {}) => fakeDb({
    tournaments: [{ id: T, settings: { v: 1, minPlayers: 1 }, entry_kind: 'team' }], teams,
    match_participants: [{ match_id: M, user_id: P1, team_side: 'A', role: 'tie:s1' }, { match_id: M, user_id: P2, team_side: 'B', role: 'tie:s1' }],
    matches: [{ ...fixture, tie_toss: null }],
  }, opts);
  beforeEach(() => { mockSlug = 'tabletennis'; });
  test('control: may start', async () => {
    db = seed();
    expect(await lineupToStartProblem(fixture)).toBeNull();
  });
  test('a failed line-up read is ReadFailed, not "no line-up" (squads:521)', async () => {
    db = seed(failWhen('match_participants'));
    await expect(lineupToStartProblem(fixture)).rejects.toThrow(ReadFailed);
  });
  test('a failed toss read never passes the start (squads:524)', async () => {
    db = seed(failWhen('matches', (q) => q.cols === 'tie_toss'));
    await expect(lineupToStartProblem(fixture)).rejects.toThrow(ReadFailed);
  });
});

describe('getWomenOnCourt', () => {
  const seed = (opts = {}) => fakeDb({
    matches: [match({ tournament_id: T })],
    tournaments: [{ id: T, settings: { v: 1, category: { minWomen: 2 } }, entry_kind: 'team' }],
    match_participants: [], team_members: [], users: [],
  }, opts);
  test('control: the rule is told', async () => {
    db = seed();
    expect((await run(getWomenOnCourt, { id: M })).body.min_women).toBe(2);
  });
  test('a failed match read is never "no women-on-court rule" (squads:702)', async () => {
    db = seed(failWhen('matches'));
    refused(await run(getWomenOnCourt, { id: M }));
  });
});

describe('setTieLineup', () => {
  const seed = (rules: object, opts = {}) => fakeDb({
    matches: [match({ status: 'scheduled', rules })], teams,
    team_members: [{ team_id: A, user_id: P1 }, { team_id: A, user_id: P2 }],
    match_participants: [{ id: 'mp1', match_id: M, user_id: P2, team_side: 'A', role: 'tie:s1' }],
    match_tie_trumps: [], users: [{ id: P1, name: 'P1', dob: '1960-01-01' }, { id: P2, name: 'P2', dob: '1960-01-01' }],
  }, opts);
  beforeEach(() => { mockSlug = 'tabletennis'; });
  const singles = { tie: { rubbers: [{ key: 's1', label: 'Singles 1', players: 1 }], win: 'first' } };
  const aged = { tie: { rubbers: [{ key: 'd1', label: 'Doubles 90+', players: 2, pairAgeMin: 90 }], win: 'first' } };
  const one = { side: 'A', lineup: { s1: [P1] } };
  const pair = { side: 'A', lineup: { d1: [P1, P2] } };
  const untouched = () => { expect(writes('match_participants')).toEqual([]); expect(db.t('match_participants').map((p) => p.user_id)).toEqual([P2]); };
  test('control: both orders save', async () => {
    db = seed(singles);
    expect((await run(setTieLineup, { id: M }, one)).statusCode).toBe(200);
    db = seed(aged);
    expect((await run(setTieLineup, { id: M }, pair)).statusCode).toBe(200);
  });
  test('a failed read of the stored orders replaces nothing (tieLineup:102)', async () => {
    db = seed(singles, failWhen('match_participants'));
    refused(await run(setTieLineup, { id: M }, one));
    untouched();
  });
  test('a failed ages read is a 5xx, not "no date of birth" (tieLineup:246)', async () => {
    // integration/next: the merged ages read also takes show_dob (p5-sec3 dobPrivacyFor) — the same read, failed
    db = seed(aged, failWhen('users', (q) => q.cols === 'id, name, username, dob, show_dob'));
    refused(await run(setTieLineup, { id: M }, pair));
    untouched();
  });
});

describe('discrepancy', () => {
  // Team A is recorded as the winner; the score says B.
  const wrong = { winner_team_id: A, status: 'completed', score_summary: { A: { score: 0 }, B: { score: 2 } } };
  const event = { id: 'e1', match_id: M, event_type: 'score', payload: {} };
  const open = { id: 'd1', match_id: M, resolved_at: null, detected_by: 'events' };
  const seed = (o: object = wrong, discrepancies: object[] = [], opts = {}) => fakeDb({ matches: [match(o)], match_events: [event], result_discrepancies: discrepancies }, opts);
  const rows = () => db.t('result_discrepancies');
  const unset = { score_summary: wrong.score_summary };
  test('control: a disagreement is recorded once', async () => {
    db = seed();
    expect((await checkAndRecordDiscrepancy(M, 'result_op')).disagrees).toBe(true);
    expect((await checkAndRecordDiscrepancy(M, 'result_op')).disagrees).toBe(true);
    expect(rows()).toHaveLength(1);
    db = seed(unset);
    expect((await checkResultBeforeRecording(M, A)).disagrees).toBe(true);
    expect(rows()).toHaveLength(1);
  });
  test('after: a failed match read is never "agrees" (discrepancy:53)', async () => {
    db = seed(wrong, [], failWhen('matches'));
    await expect(checkAndRecordDiscrepancy(M, 'result_op')).rejects.toThrow(ReadFailed);
    expect(writes()).toEqual([]);
  });
  test('after: a failed event count never closes the open row (discrepancy:65)', async () => {
    db = seed(wrong, [open], failWhen('match_events'));
    await expect(checkAndRecordDiscrepancy(M, 'result_op')).rejects.toThrow(ReadFailed);
    expect(rows()[0]!.resolved_at).toBeNull();
    expect(writes()).toEqual([]);
  });
  test('unsent play: a failed open-row read adds no second row (discrepancy:166)', async () => {
    db = seed(wrong, [open], failWhen('result_discrepancies'));
    await expect(recordUnsentPlayForFinalMatch(M, 3)).rejects.toThrow(ReadFailed);
    expect(rows()).toHaveLength(1);
  });
  test('before: a failed match read is never "go ahead" (discrepancy:211)', async () => {
    db = seed(unset, [], failWhen('matches'));
    await expect(checkResultBeforeRecording(M, A)).rejects.toThrow(ReadFailed);
    expect(writes()).toEqual([]);
  });
  test('before: a failed open-row read adds no second row (discrepancy:236)', async () => {
    db = seed(unset, [open], failWhen('result_discrepancies'));
    await expect(checkResultBeforeRecording(M, A)).rejects.toThrow(ReadFailed);
    expect(rows()).toHaveLength(1);
    expect(writes()).toEqual([]);
  });
});

describe('util reads', () => {
  test('isKnockoutBracketMatch: a failed stage read is never "not a knockout" (knockout:28)', async () => {
    const m = { id: M, tournament_id: T, round: 1, group_label: null };
    const seed = (opts = {}) => fakeDb({ tournaments: [{ id: T, format: 'swiss' }], matches: [match({ tournament_id: T, bracket: 'ko' })] }, opts);
    db = seed();
    expect(await isKnockoutBracketMatch(m)).toBe(true);
    db = seed(failWhen('matches'));
    await expect(isKnockoutBracketMatch(m)).rejects.toThrow(ReadFailed);
  });
  test('applyRecordDeltas: a failed record read is never "no record" (matchVoid:205)', async () => {
    const delta = [{ user_id: P1, matches_played: 1, wins: 1, losses: 0, draws: 0, rating: 10 }];
    const seed = (opts = {}) => fakeDb({ user_sport_profiles: [{ user_id: P1, sport_id: 's', rating: 1210, matches_played: 3, wins: 2, losses: 1, draws: 0 }] }, opts);
    db = seed();
    await applyRecordDeltas('s', delta, -1);
    expect(db.t('user_sport_profiles')[0]!.wins).toBe(1);
    db = seed(failWhen('user_sport_profiles'));
    await expect(applyRecordDeltas('s', delta, -1)).rejects.toThrow(ReadFailed);
    expect(writes()).toEqual([]);
  });
  test('pendingRankedOpponent: a failed answer read is ReadFailed (singles:114)', async () => {
    const m = { id: M, is_ranked: true, created_by: ME };
    const seed = (opts = {}) => fakeDb({
      match_participants: [{ match_id: M, user_id: ME, team_side: 'A' }, { match_id: M, user_id: P1, team_side: 'B' }],
      match_availability: [{ match_id: M, user_id: P1, status: 'available' }],
    }, opts);
    db = seed();
    expect((await pendingRankedOpponent(m)).pending).toBe(false);
    db = seed(failWhen('match_availability'));
    await expect(pendingRankedOpponent(m)).rejects.toThrow(ReadFailed);
  });
});
