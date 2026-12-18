/**
 * Closing check (18 Dec 2026):
 *  N1 · the warning seen is the one that stands now, on every path a question's decision takes: the correction's
 *       impact read gives its key; a correction started with a key from before a round was paired is asked again; a
 *       question's Replay passes the key to BOTH its steps (the void and the fresh copy) — a round paired between them is
 *       asked about, never saved over unseen.
 *  B1 class (a result's follow-on writes after its claim) · a void's take-out of its winner from the next round, a
 *       replay decision's slots cleared, a restore's move on: each checked; one not saved is said, and doing it again
 *       finishes it.
 * Harness from boardAudit2LaterRoundsGateD1.
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
type Q = { cols: string | null; set?: any };
let db = fakeDb();
let hook: ((t: string, op: Op, q: Q) => { message: string } | null | void) | null = null;
const mockAdvance = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/follows', () => ({ ...jest.requireActual('../utils/follows'), notifyFollowers: jest.fn(async () => undefined), resultFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), canOfficiateMatch: jest.fn(async () => true) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess', allows_draw: true })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'chess') }));
jest.mock('../controllers/tournaments.controller', () => ({
  ...jest.requireActual('../controllers/tournaments.controller'),
  advanceTournamentWinner: (...a: unknown[]) => mockAdvance(...a), recrownAfterVoidChange: jest.fn(async () => undefined),
}));
// eslint-disable-next-line import/first
import { voidMatch, unvoidMatch, getCorrectionImpact, startCorrection } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';
// eslint-disable-next-line import/first
import { decideQuestion } from '../controllers/questions.controller';

const T = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const S = '99999999-9999-4999-8999-999999999999';
const M = '11111111-1111-4111-8111-111111111111';
const p = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const nm = (i: number) => ['Anand', 'Carlsen', 'Gukesh', 'Humpy'][i - 1]!;
const game = (id: string, round: number, no: number, a: number, b: number, over: Record<string, unknown> = {}) => ({
  id, sport_id: S, tournament_id: T, created_by: ORG, umpire_id: null, scorer_id: null, round, match_no: no, bracket: null, group_label: null,
  team_a_id: p(a), team_b_id: p(b), team_a_name: nm(a), team_b_name: nm(b), status: 'scheduled', winner_team_id: null, score_summary: {},
  voided_at: null, replaced_by: null, next_match_id: null, next_slot: null, loser_next_match_id: null, loser_next_slot: null, third_place: false,
  is_ranked: false, rules: {}, scheduled_at: '2026-12-20T04:30:00Z', completed_at: null, ...over,
});
const done = () => ({ status: 'completed', winner_team_id: p(1), completed_at: new Date().toISOString(), score_summary: { A: { score: 1 }, B: { score: 0 } } });
const swiss = () => {
  hook = null;
  db = fakeDb({
    sports: [{ id: S, slug: 'chess', is_active: true }],
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: S, format: 'swiss', created_by: ORG, organizer_id: ORG, status: 'live', entry_kind: 'singles', tiebreaker_rules: ['buchholz'], settings: { v: 1, rev: 'r0', swiss: { rounds: 4, paired: 2, tpn: [1, 2, 3, 4].map(p) } } }],
    tournament_entries: [1, 2, 3, 4].map((i) => ({ id: `e${i}`, tournament_id: T, team_id: p(i), status: 'approved', team: { id: p(i), name: nm(i) } })),
    matches: [game(M, 1, 0, 1, 2, done()), game('m-r1-b', 1, 1, 3, 4, { status: 'completed', winner_team_id: p(3), completed_at: new Date().toISOString() }), game('m-r2-a', 2, 0, 1, 3), game('m-r2-b', 2, 1, 4, 2)],
    tournament_organisers: [], match_participants: [], tournament_changes: [],
  }, { jsonPaths: true, fail: (t, op, q) => hook?.(t, op, q) ?? null });
};
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const call = async (fn: any, params: Record<string, string>, body: Record<string, unknown> = {}) => { const r = res(); await fn({ userId: ORG, params, body, query: {}, headers: {}, get: () => undefined, header: () => undefined } as any, r); return r; };
const tm = () => db.t('matches').find((m) => m.id === M)!;
const round3 = () => db.t('matches').push(game('r3-new', 3, 0, 1, 4));
beforeEach(() => { mockAdvance.mockReset(); mockAdvance.mockResolvedValue(undefined); jest.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

describe('N1 · the key of the warning shown', () => {
  test('the correction’s impact read gives the key the 409 gives', async () => {
    swiss();
    const read = await call(getCorrectionImpact, { id: M });
    const refused = await call(startCorrection, { id: M }, { reason: 'Wrong winner' });
    expect(refused.statusCode).toBe(409);
    expect([typeof read.body.key, read.body.key]).toEqual(['string', refused.body.key]);
  });
  test('control: nothing later paired → impact null, key null', async () => {
    swiss();
    db.t('matches').splice(2, 2); db.t('tournaments')[0]!.settings.swiss.paired = 1;
    const read = await call(getCorrectionImpact, { id: M });
    expect([read.body.impact, read.body.key]).toEqual([null, null]);
  });
  test('a correction started with the key shown → started', async () => {
    swiss();
    const { body } = await call(getCorrectionImpact, { id: M });
    const r = await call(startCorrection, { id: M }, { reason: 'Wrong winner', later_rounds_ok: true, later_rounds_key: body.key });
    expect(r.statusCode).toBe(200);
  });
  test('…with a key from before round 3 was paired → asked again (the new key), not started', async () => {
    swiss();
    const { body } = await call(getCorrectionImpact, { id: M });
    round3();
    const r = await call(startCorrection, { id: M }, { reason: 'Wrong winner', later_rounds_ok: true, later_rounds_key: body.key });
    expect([r.statusCode, r.body.code, r.body.impact.later_rounds]).toEqual([409, 'LATER_ROUNDS_PAIRED', [2, 3]]);
    expect(r.body.key).not.toBe(body.key);
    expect(db.t('tournament_changes').filter((c) => c.kind === 'result_correction')).toEqual([]);
  });

  const ask = () => { swiss(); db.t('tournament_changes').push({ id: 'q1', tournament_id: T, match_id: M, kind: 'result_question', actor_id: p(2), reason: 'Flag fell first', before: {}, created_at: new Date().toISOString(), closed_at: null }); };
  const Qrow = () => db.t('tournament_changes').find((c) => c.id === 'q1')!;
  test('a question’s "Correct it" with a stale key → asked again, the question still open', async () => {
    ask();
    const { body } = await call(getCorrectionImpact, { id: M });
    round3();
    const r = await call(decideQuestion, { id: M }, { decision: 'correct', later_rounds_ok: true, later_rounds_key: body.key });
    expect([r.statusCode, r.body.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
    expect(Qrow().closed_at).toBeNull();
  });
  test('a question’s Replay with the key shown → voided, the copy made, closed', async () => {
    ask();
    const { body } = await call(getCorrectionImpact, { id: M });
    const r = await call(decideQuestion, { id: M }, { decision: 'replay', later_rounds_ok: true, later_rounds_key: body.key });
    expect(r.statusCode).toBe(200);
    expect([!!tm().voided_at, !!tm().replaced_by, Qrow().outcome]).toEqual([true, true, 'replay']);
  });
  test('a round paired between the Replay’s void and its fresh copy → the copy asks (never made unseen); the answer says it is voided', async () => {
    ask();
    const { body } = await call(getCorrectionImpact, { id: M });
    hook = (t, op, q) => { if (t === 'matches' && op === 'update' && q.set?.voided_at) { hook = null; round3(); } };
    const r = await call(decideQuestion, { id: M }, { decision: 'replay', later_rounds_ok: true, later_rounds_key: body.key });
    expect([r.statusCode, r.body.code, r.body.at, r.body.voided]).toEqual([409, 'LATER_ROUNDS_PAIRED', 'replace', true]);
    expect([!!tm().voided_at, tm().replaced_by]).toEqual([true, null]);
    expect(Qrow().closed_at).toBeNull();
  });
  // Closing re-check RN1-f (checker's probe closingRecheckN1Replay, adopted unchanged): the Replay's VOID step takes the key too.
  test('a question’s Replay with a key from before round 3 was paired → asked again at the void: nothing voided, the question open', async () => {
    ask();
    const { body } = await call(getCorrectionImpact, { id: M });
    round3();
    const r = await call(decideQuestion, { id: M }, { decision: 'replay', later_rounds_ok: true, later_rounds_key: body.key });
    expect([r.statusCode, r.body.code, r.body.at]).toEqual([409, 'LATER_ROUNDS_PAIRED', 'void']);
    expect([tm().voided_at, tm().replaced_by, Qrow().closed_at]).toEqual([null, null, null]);
  });
});

/* ---- a knockout: the result's follow-ons ---- */
const ko = () => {
  hook = null;
  db = fakeDb({
    sports: [{ id: S, slug: 'chess', is_active: true }],
    tournaments: [{ id: T, name: 'Cup', sport_id: S, format: 'knockout', created_by: ORG, organizer_id: ORG, status: 'live', entry_kind: 'singles', tiebreaker_rules: [], settings: { v: 1 } }],
    tournament_entries: [1, 2, 3, 4].map((i) => ({ id: `e${i}`, tournament_id: T, team_id: p(i), status: 'approved', team: { id: p(i), name: nm(i) } })),
    matches: [game(M, 1, 0, 1, 2, { ...done(), next_match_id: 'f', next_slot: 'A' }), game('s2', 1, 1, 3, 4, { next_match_id: 'f', next_slot: 'B' }),
      game('f', 2, 0, 1, 3, { team_b_id: null, team_b_name: 'TBD' })],
    tournament_organisers: [], match_participants: [], tournament_changes: [],
  }, { jsonPaths: true, fail: (t, op, q) => hook?.(t, op, q) ?? null });
};
const fin = () => db.t('matches').find((m) => m.id === 'f')!;
const slotClear = (t: string, op: Op, q: Q) => t === 'matches' && op === 'update' && q.set?.team_a_name === 'TBD';

describe('a void’s winner out of the next round', () => {
  test('control → voided, Anand out of the final', async () => {
    ko();
    const r = await call(voidMatch, { id: M }, { reason: 'Wrong winner' });
    expect(r.statusCode).toBe(200);
    expect([!!tm().voided_at, fin().team_a_id]).toEqual([true, null]);
  });
  test('the take-out fails → 503 VOID_NOT_FINISHED, partial (voided, Anand still in the final); voiding again finishes it', async () => {
    ko();
    hook = (t, op, q) => (slotClear(t, op, q) ? { message: 'write failed' } : null);
    const r = await call(voidMatch, { id: M }, { reason: 'Wrong winner' });
    hook = null;
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'VOID_NOT_FINISHED', true]);
    expect([!!tm().voided_at, fin().team_a_id]).toEqual([true, p(1)]);
    const again = await call(voidMatch, { id: M }, { reason: 'Wrong winner' });
    expect([again.statusCode, again.body.already_voided, fin().team_a_id]).toEqual([200, true, null]);
  });
  test('a voided fixture replaced since → voiding again never takes its copy’s winner out', async () => {
    ko();
    Object.assign(tm(), { voided_at: new Date().toISOString(), replaced_by: 'copy-1' });
    const r = await call(voidMatch, { id: M }, { reason: 'Wrong winner' });
    expect([r.statusCode, fin().team_a_id]).toEqual([200, p(1)]);
  });
});

describe('a replay decision’s slots in the next round', () => {
  const abandoned = () => { ko(); Object.assign(tm(), { status: 'abandoned', winner_team_id: p(1) }); };
  test('control → replayed, Anand out of the final', async () => {
    abandoned();
    const r = await call(decideMatch, { id: M }, { decision: 'replay', reason: 'Power cut' });
    expect([r.statusCode, tm().status, fin().team_a_id]).toEqual([200, 'scheduled', null]);
  });
  test('the slot clear fails → 503, nothing changed', async () => {
    abandoned();
    hook = (t, op, q) => (slotClear(t, op, q) ? { message: 'write failed' } : null);
    const r = await call(decideMatch, { id: M }, { decision: 'replay', reason: 'Power cut' });
    expect([r.statusCode, r.body.code, tm().status, fin().team_a_id]).toEqual([503, 'DECISION_NOT_SAVED', 'abandoned', p(1)]);
  });
  test('the decision itself not saved → the slot put back (Anand in the final again)', async () => {
    abandoned();
    hook = (t, op, q) => (t === 'matches' && op === 'update' && q.set?.score_summary?.decision ? { message: 'write failed' } : null);
    const r = await call(decideMatch, { id: M }, { decision: 'replay', reason: 'Power cut' });
    expect(r.statusCode).toBe(500);
    expect([tm().status, fin().team_a_id, fin().team_a_name]).toEqual(['abandoned', p(1), 'Anand']);
  });
  test('…and the put-back fails too → partial', async () => {
    abandoned();
    hook = (t, op, q) => (t === 'matches' && op === 'update' && (q.set?.score_summary?.decision || q.set?.team_a_id === p(1)) ? { message: 'write failed' } : null);
    const r = await call(decideMatch, { id: M }, { decision: 'replay', reason: 'Power cut' });
    expect([r.statusCode, r.body.partial]).toEqual([503, true]);
  });
});

describe('a restore’s move on', () => {
  const voided = () => { ko(); Object.assign(tm(), { voided_at: new Date().toISOString(), void_reason: 'x' }); Object.assign(fin(), { team_a_id: null, team_a_name: 'TBD' }); };
  test('control → restored, moved on with every step checked', async () => {
    voided();
    const r = await call(unvoidMatch, { id: M });
    expect(r.statusCode).toBe(200);
    expect(mockAdvance).toHaveBeenCalledWith(M, { strict: true });
  });
  test('the move on fails → 503 RESTORE_NOT_FINISHED, partial (restored); restoring again finishes it', async () => {
    voided();
    mockAdvance.mockRejectedValueOnce(new Error('write failed'));
    const r = await call(unvoidMatch, { id: M });
    expect([r.statusCode, r.body.code, r.body.partial, tm().voided_at]).toEqual([503, 'RESTORE_NOT_FINISHED', true, null]);
    mockAdvance.mockClear();
    const again = await call(unvoidMatch, { id: M });
    expect([again.statusCode, again.body.already_active]).toEqual([200, true]);
    expect(mockAdvance).toHaveBeenCalledWith(M, { strict: true });
  });
});
