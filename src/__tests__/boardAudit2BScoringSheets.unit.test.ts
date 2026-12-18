/**
 * Board audit round 2 (class sweep) · scoring and match-sheet gates: a failed read never credits a sent-off player,
 * writes a typed result over play on the pad, shows "nobody banned", skips the board order, sets a second decider,
 * moves matches without the dates, or raises a second question.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true), canDefault: jest.fn(async () => true), tournamentOrganiserIds: jest.fn(async () => []) }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentChanges', () => ({ ...jest.requireActual('../utils/tournamentChanges'), logChange: jest.fn(async () => undefined) }));
let mockSlug = 'football';
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's', slug: mockSlug, is_active: true })) }));
// eslint-disable-next-line import/first
import { typedScore, validateScoringEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { getBannedForMatch } from '../controllers/squads.controller';
// eslint-disable-next-line import/first
import { setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { createDecider } from '../controllers/decider.controller';
// eslint-disable-next-line import/first
import { postponeTournament } from '../controllers/reschedule.controller';
// eslint-disable-next-line import/first
import { askQuestion } from '../controllers/questions.controller';
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';

const id = (n: number) => `f4f4f4f4-f4f4-4f4f-8f4f-${String(n).padStart(12, '0')}`;
const M = id(1); const ME = id(2); const T = id(3); const P1 = id(4); const P2 = id(5); const A = id(10); const B = id(11);
const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
const failWhen = (table: string, when: (q: Q) => boolean = () => true) => ({ fail: (t: string, op: string, q: Q) => (t === table && op === 'select' && when(q) ? boom : null) });

const run = async (fn: any, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: ME, params, query: {}, body, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const match = (o: object = {}) => ({ id: M, sport_id: 's', tournament_id: null, status: 'live', created_by: ME, umpire_id: null, scorer_id: null, is_ranked: false, round: null, group_label: null, team_a_id: A, team_b_id: B, team_a_name: 'A', team_b_name: 'B', score_summary: {}, format: null, overs: null, rules: {}, voided_at: null, tie_toss: null, created_at: '2026-12-01T00:00:00Z', ...o });
const inserts = (table: string) => db.log.filter((l) => l.table === table && l.op === 'insert');

describe('a sent-off player (red-card reads)', () => {
  const seed = (opts = {}) => fakeDb({ match_events: [{ id: 'c', match_id: M, event_type: 'card', payload: { kind: 'red', player_id: P1, team_side: 'A' } }] }, opts);
  const goal = { event_type: 'score', payload: { team_side: 'A', player_id: P1, points: 1, kind: 'goal' } };
  const kick = { event_type: 'note', payload: { kind: 'shootout_kick', team_side: 'A', player_id: P1, scored: true } };
  beforeEach(() => { mockSlug = 'football'; });
  test('control: refused', async () => {
    db = seed();
    expect((await validateScoringEvent(M, match() as never, goal))?.body.code).toBe('PLAYER_SENT_OFF');
    expect((await validateScoringEvent(M, match() as never, kick))?.body.code).toBe('SHOOTOUT_SENT_OFF');
  });
  test.each([['a goal', goal], ['a shoot-out kick', kick]])('%s: a failed card read never lets it through', async (_n, ev) => {
    db = seed(failWhen('match_events', (q) => q.cols === 'id'));
    await expect(validateScoringEvent(M, match() as never, ev)).rejects.toThrow(ReadFailed);
  });
});

describe('typed score over play on the pad (SCORED_ON_PAD)', () => {
  const ev = (event_type: string) => ({ id: 'e', match_id: M, event_type, payload: event_type === 'result' ? { winner: 'white' } : { team_side: 'A', points: 1 }, created_at: '2026-12-01T01:00:00Z' });
  const sets = [{ a: 21, b: 10 }, { a: 21, b: 12 }];
  const cases: Array<[string, string, object, object, string]> = [
    ['points (badminton)', 'badminton', {}, { sets }, 'score'],
    ['periods (football)', 'football', {}, { periods: [{ a: 1, b: 0 }, { a: 0, b: 0 }] }, 'score'],
    ['chess boards', 'chess', { tie: { rubbers: [{ key: 'b1', label: 'Board 1', players: 1 }, { key: 'b2', label: 'Board 2', players: 1 }], win: 'first' } }, { boards: ['white', 'white'] }, 'result'],
  ];
  const seed = (rules: object, kind: string, opts = {}) => fakeDb({ matches: [match({ rules })], match_events: [ev(kind)], match_participants: [], match_scoring_leases: [], scoring_leases: [], match_tie_trumps: [], teams: [], tournaments: [] }, opts);
  test.each(cases)('control %s: refused', async (_n, slug, rules, body, kind) => {
    mockSlug = slug; db = seed(rules, kind);
    expect((await run(typedScore, { id: M }, body)).body.code).toBe('SCORED_ON_PAD');
  });
  test.each(cases)('%s: a failed count writes no typed result', async (_n, slug, rules, body, kind) => {
    mockSlug = slug; db = seed(rules, kind, failWhen('match_events', (q) => q.cols === 'id'));
    expect((await run(typedScore, { id: M }, body)).statusCode).toBeGreaterThanOrEqual(500);
    expect(inserts('match_events')).toEqual([]);
    expect(db.t('match_events')).toHaveLength(1);
  });
});

describe('getBannedForMatch', () => {
  const seed = (opts = {}) => fakeDb({ matches: [match({ tournament_id: T })], tournaments: [] }, opts);
  test('control: no tournament row → nobody', async () => {
    db = seed();
    expect((await run(getBannedForMatch, { id: M })).body).toEqual({ A: [], B: [] });
  });
  test.each(['matches', 'tournaments'])('a failed %s read is never "nobody banned"', async (table) => {
    db = seed(failWhen(table));
    expect((await run(getBannedForMatch, { id: M })).statusCode).toBeGreaterThanOrEqual(500);
  });
});

describe('a fixed board order', () => {
  const rules = { tie: { rubbers: [{ key: 'b1', label: 'Board 1', players: 1 }, { key: 'b2', label: 'Board 2', players: 1 }], win: 'first', boardOrder: true } };
  const seed = (opts = {}) => fakeDb({
    matches: [match({ tournament_id: T, status: 'scheduled', rules })], tournaments: [{ id: T, created_by: ME, settings: { v: 1 } }], teams: [{ id: A, name: 'A' }, { id: B, name: 'B' }],
    team_members: [{ team_id: A, user_id: P1 }, { team_id: A, user_id: P2 }], match_participants: [], match_tie_trumps: [], users: [],
    tournament_squads: [{ id: '1', tournament_id: T, team_id: A, user_id: P1, jersey_number: 1, removed_at: null }, { id: '2', tournament_id: T, team_id: A, user_id: P2, jersey_number: 2, removed_at: null }],
  }, opts);
  const wrong = { side: 'A', lineup: { b1: [P2], b2: [P1] } };
  beforeEach(() => { mockSlug = 'chess'; });
  test('control: the wrong order is refused', async () => {
    db = seed();
    expect((await run(setTieLineup, { id: M }, wrong)).body.code).toBe('BOARD_ORDER');
  });
  test('a failed squad read saves no order', async () => {
    db = seed(failWhen('tournament_squads'));
    expect((await run(setTieLineup, { id: M }, wrong)).statusCode).toBeGreaterThanOrEqual(500);
    expect(inserts('match_participants')).toEqual([]);
    expect(db.t('match_participants')).toEqual([]);
  });
});

describe('createDecider: one still to play', () => {
  const seed = (opts = {}) => fakeDb({
    tournaments: [{ id: T, sport_id: 's', format: 'round_robin', status: 'live', settings: { v: 1, deciders: [{ group: '', match_id: M, team_ids: [A, B] }] }, entry_kind: 'team', match_rules: null, venue: null, city_id: null }],
    tournament_entries: [{ tournament_id: T, team_id: A, status: 'approved', group_label: null }, { tournament_id: T, team_id: B, status: 'approved', group_label: null }],
    matches: [match({ status: 'scheduled' })], teams: [{ id: A, name: 'A' }, { id: B, name: 'B' }],
  }, opts);
  beforeEach(() => { mockSlug = 'football'; });
  test('control: DECIDER_OPEN', async () => {
    db = seed();
    expect((await run(createDecider, { id: T }, { team_ids: [A, B] })).body.code).toBe('DECIDER_OPEN');
  });
  test('a failed read makes no second decider', async () => {
    db = seed(failWhen('matches'));
    expect((await run(createDecider, { id: T }, { team_ids: [A, B] })).statusCode).toBeGreaterThanOrEqual(500);
    expect(db.t('matches')).toHaveLength(1);
  });
});

describe('postponeTournament: the dates', () => {
  const at = '2026-12-20T04:00:00.000Z';
  const seed = (status: string, opts = {}) => fakeDb({
    tournaments: [{ id: T, parent_id: null, is_parent: false, status, start_date: '2026-12-20', end_date: null, registration_deadline: null, settings: {} }],
    matches: [{ ...match({ tournament_id: T, status: 'scheduled' }), scheduled_at: at, called_at: null }], tournament_entries: [], tournament_organisers: [], tournament_changes: [],
  }, opts);
  test('control: finished is refused', async () => {
    db = seed('completed');
    expect((await run(postponeTournament, { id: T }, { days: 2 })).body.code).toBe('TOURNAMENT_FINISHED');
  });
  test('a failed dates read moves no match', async () => {
    // integration/next: the merged dates read also takes settings (p5-sec3) — the same read, failed
    db = seed('completed', failWhen('tournaments', (q) => q.cols === 'id, status, start_date, end_date, registration_deadline, settings'));
    expect((await run(postponeTournament, { id: T }, { days: 2 })).statusCode).toBeGreaterThanOrEqual(500);
    expect(db.t('matches')[0]!.scheduled_at).toBe(at);
  });
});

describe('askQuestion: one already open', () => {
  const seed = (opts = {}) => fakeDb({
    matches: [match({ tournament_id: T, status: 'completed', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })],
    team_members: [{ team_id: A, user_id: ME, role: 'captain' }], teams: [],
    tournament_changes: [{ id: 'q', tournament_id: T, match_id: M, kind: 'result_question', closed_at: null }],
  }, opts);
  test('control: QUESTION_OPEN', async () => {
    db = seed();
    expect((await run(askQuestion, { id: M }, { reason: 'wrong score' })).body.code).toBe('QUESTION_OPEN');
  });
  test('a failed read asks no second one', async () => {
    db = seed(failWhen('tournament_changes'));
    expect((await run(askQuestion, { id: M }, { reason: 'wrong score' })).statusCode).toBeGreaterThanOrEqual(500);
    expect(db.t('tournament_changes')).toHaveLength(1);
  });
});
