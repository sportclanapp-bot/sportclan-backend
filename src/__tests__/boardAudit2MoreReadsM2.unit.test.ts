/**
 * Board audit round 2 (mutation survivors) · decide-a-replay, DLS / reduce overs, assistant officials and replaced
 * fixtures: a failed read is a 5xx / ReadFailed and the guarded write does not happen.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  canOfficiateMatch: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true),
}));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
let mockSlug = 'chess';
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's', slug: mockSlug, is_active: true, allows_draw: true })) }));
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';
// eslint-disable-next-line import/first
import { applyDLS, reduceOvers } from '../controllers/matchFeatures.controller';
// eslint-disable-next-line import/first
import { setMatchAssistants } from '../controllers/matchOfficials.controller';
// eslint-disable-next-line import/first
import { replaceVoidedMatch, undoReplacement } from '../controllers/matchReplace.controller';
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';

const id = (n: number) => `b2b2b2b2-b2b2-4b2b-8b2b-${String(n).padStart(12, '0')}`;
const M = id(1); const ME = id(2); const NEXT = id(3); const P = id(4); const T = id(5); const LOSERS = id(6); const P2 = id(7); const TP = id(8); const COPY = id(9); const A = id(10); const B = id(11);
const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
const failWhen = (table: string, when: (q: Q) => boolean = () => true, on = 'select') => ({ fail: (t: string, op: string, q: Q) => (t === table && op === on && when(q) ? boom : null) });

const run = async (fn: any, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: ME, params: { id: M }, query: {}, body, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const match = (o: object = {}) => ({ id: M, sport_id: 's', tournament_id: null, status: 'live', created_by: ME, umpire_id: null, scorer_id: null, is_ranked: false, round: null, group_label: null, bracket: null, next_match_id: null, next_slot: null, loser_next_match_id: null, loser_next_slot: null, winner_team_id: null, team_a_id: A, team_b_id: B, team_a_name: 'A', team_b_name: 'B', score_summary: {}, format: null, overs: null, rules: {}, voided_at: null, toss_choice: null, scheduled_at: '2026-12-01T10:00:00Z', ...o });
const row = (mid = M) => db.t('matches').find((x) => x.id === mid)!;
const writes = (table: string) => db.log.filter((l) => l.table === table && l.op !== 'select');
const refused = (r: { statusCode: number }) => expect(r.statusCode).toBeGreaterThanOrEqual(500);
const teams = [{ id: A, name: 'A' }, { id: B, name: 'B' }];

describe('decideMatch replay: the losers’ next match', () => {
  beforeEach(() => { mockSlug = 'chess'; });
  const seed = (opts = {}) => fakeDb({
    tournaments: [{ id: T, format: 'knockout', settings: {} }],
    matches: [
      match({ tournament_id: T, round: 1, status: 'abandoned', winner_team_id: A, loser_next_match_id: LOSERS, loser_next_slot: 'A' }),
      match({ id: LOSERS, tournament_id: T, status: 'live', round: 2, team_a_id: B, team_b_id: null }),
    ],
    match_events: [], match_participants: [], teams, tournament_changes: [],
  }, opts);
  const replay = { decision: 'replay', reason: 'flooded' };
  test('control: refused once it has started', async () => {
    db = seed();
    expect((await run(decideMatch, replay)).body.code).toBe('NEXT_ROUND_STARTED');
  });
  test('a failed read writes nothing (matchDecision:132)', async () => {
    db = seed(failWhen('matches', (q) => q.cols === 'id, status'));
    refused(await run(decideMatch, replay));
    expect(writes('matches')).toEqual([]);
    expect(row().status).toBe('abandoned');
  });
});

describe('DLS and reduced overs', () => {
  beforeEach(() => { mockSlug = 'cricket'; });
  const stored = { toss_winner_side: 'A', A: { runs: 100, wickets: 1, balls: 60 }, B: { runs: 0, wickets: 0, balls: 0 } };
  const seed = (opts = {}) => fakeDb({
    matches: [match({ format: 'T20', overs: 20, toss_choice: 'bat', score_summary: stored })],
    match_participants: [{ match_id: M, user_id: ME, team_side: 'A' }, { match_id: M, user_id: P, team_side: 'A' }, { match_id: M, user_id: P2, team_side: 'B' }],
    match_events: [], teams,
  }, opts);
  const dls = { team1_score: 150, total_overs: 20, team2_overs_remaining: 10, team2_wickets: 1 };
  test('control: applied, and overs reduced', async () => {
    db = seed();
    expect((await run(applyDLS, dls)).body.applied).toBe(true);
    db = seed();
    expect((await run(reduceOvers, { overs: 12 })).statusCode).toBe(200);
    expect(row().overs).toBe(12);
  });
  test('applyDLS: a failed match read stores no target (matchFeatures:445)', async () => {
    db = seed(failWhen('matches', (q) => q.cols === 'score_summary, toss_choice, rules, format, overs'));
    refused(await run(applyDLS, dls));
    expect(writes('matches')).toEqual([]);
    expect(row().score_summary).toEqual(stored);
  });
  test('applyDLS: a failed line-up read stores no target (matchFeatures:452)', async () => {
    db = seed(failWhen('match_participants'));
    refused(await run(applyDLS, dls));
    expect(writes('matches')).toEqual([]);
  });
  test('reduceOvers: a failed line-up read changes no overs (matchFeatures:537)', async () => {
    db = seed(failWhen('match_participants'));
    refused(await run(reduceOvers, { overs: 12 }));
    expect(writes('matches')).toEqual([]);
    expect(row().overs).toBe(20);
  });
});

describe('setMatchAssistants', () => {
  beforeEach(() => { mockSlug = 'football'; });
  const seed = (o: object = {}, officials: object[] = [], opts = {}) => fakeDb({
    sports: [{ id: 's', slug: 'football' }],
    matches: [match({ status: 'scheduled', ...o })],
    users: [{ id: ME, name: 'Me' }, { id: P, name: 'Pia' }, { id: P2, name: 'Quin' }],
    match_officials: officials, match_participants: [{ match_id: M, user_id: P, team_side: 'A' }], teams,
  }, opts);
  const assign = (user_id: string) => ({ assignments: [{ role: 'assistant_referee_1', user_id }] });
  const held = [{ id: 'o1', match_id: M, user_id: P, role: 'assistant_referee_1', removed_at: null }];
  test('control: replaces the holder; a ranked player is refused', async () => {
    db = seed({}, held);
    expect((await run(setMatchAssistants, assign(P2))).statusCode).toBe(200);
    expect(db.t('match_officials').filter((o) => !o.removed_at).map((o) => o.user_id)).toEqual([P2]);
    db = seed({ is_ranked: true });
    expect((await run(setMatchAssistants, assign(P))).body.code).toBe('OFFICIAL_IS_PLAYER');
  });
  test('a failed officials read seats nobody over the holder (matchOfficials:51)', async () => {
    db = seed({}, held, failWhen('match_officials'));
    refused(await run(setMatchAssistants, assign(P2)));
    expect(writes('match_officials')).toEqual([]);
    expect(db.t('match_officials')).toHaveLength(1);
  });
  test('a failed line-up read never seats a ranked player (matchOfficials:119)', async () => {
    db = seed({ is_ranked: true }, [], failWhen('match_participants'));
    refused(await run(setMatchAssistants, assign(P)));
    expect(db.t('match_officials')).toEqual([]);
  });
});

describe('replaceVoidedMatch: a later match already played', () => {
  const seed = (nextStatus: string, thirdStatus: string, opts = {}) => fakeDb({
    matches: [
      match({ tournament_id: T, status: 'completed', voided_at: '2026-12-02T00:00:00Z', replaced_by: null, winner_team_id: A, next_match_id: NEXT, round: 1 }),
      match({ id: NEXT, tournament_id: T, status: nextStatus, round: 2, third_place: false }),
      match({ id: TP, tournament_id: T, status: thirdStatus, round: 2, third_place: true }),
    ],
    match_participants: [], tournaments: [{ id: T, status: 'live' }],
  }, opts);
  const nothing = () => { expect(row().replaced_by).toBeNull(); expect(db.t('matches')).toHaveLength(3); };
  test('control: refused', async () => {
    for (const [n, t] of [['live', 'scheduled'], ['scheduled', 'live']]) {
      db = seed(n!, t!);
      expect((await run(replaceVoidedMatch)).body.code).toBe('NEXT_ROUND_PLAYED');
    }
  });
  test('a failed next-match read makes no copy (matchReplace:39)', async () => {
    db = seed('scheduled', 'live', failWhen('matches', (q) => q.cols === 'id, next_match_id, third_place'));
    refused(await run(replaceVoidedMatch));
    nothing();
  });
  test('a failed third-place read makes no copy (matchReplace:41)', async () => {
    db = seed('scheduled', 'live', failWhen('matches', (q) => q.cols === 'id'));
    refused(await run(replaceVoidedMatch));
    nothing();
  });
  test('a failed later-match read makes no copy (matchReplace:47)', async () => {
    db = seed('live', 'scheduled', failWhen('matches', (q) => q.cols === 'id, status, voided_at'));
    refused(await run(replaceVoidedMatch));
    nothing();
  });
});

describe('undoReplacement', () => {
  const seed = (copyStatus: string, opts = {}) => fakeDb({
    matches: [match({ tournament_id: T, replaced_by: COPY }), match({ id: COPY, tournament_id: T, status: copyStatus })],
  }, opts);
  const original = { id: M, tournament_id: T, replaced_by: COPY };
  test('control: a played copy refuses the restore', async () => {
    db = seed('live');
    expect((await undoReplacement(original))?.body.code).toBe('REPLACEMENT_PLAYED');
    expect(row().replaced_by).toBe(COPY);
  });
  test('a failed cancel of the copy is ReadFailed, not "it was played" (matchReplace:134)', async () => {
    db = seed('scheduled', failWhen('matches', () => true, 'update'));
    await expect(undoReplacement(original)).rejects.toThrow(ReadFailed);
    expect(row().replaced_by).toBe(COPY);
  });
  test('a failed status read of the copy restores nothing (matchReplace:138)', async () => {
    db = seed('live', failWhen('matches', (q) => q.cols === 'status'));
    await expect(undoReplacement(original)).rejects.toThrow(ReadFailed);
    expect(row().replaced_by).toBe(COPY);
  });
});
