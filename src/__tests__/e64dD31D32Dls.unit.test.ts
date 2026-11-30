/**
 * E64 decisions D-31 (G1-002) and D-32 (G1-003), Dipak 30 Nov 2026:
 *  D-31 · "Set target" also cuts the chase to the overs the calculator was given: the server stores them
 *         (dls_overs = what the chase had faced, as the app sent it, + what is left) and the shared rule
 *         cricketRules.chaseOvers / chaseBalls reads them — the end-of-match rule (cricketStage) ends the chase there.
 *  D-32 · 0 overs remaining is allowed once the chase has started: its par score decides it. A chase that never
 *         started is still refused (nothing to decide).
 * Harness as e64019DlsPreview.
 */
type Q = string[];
let mockLog: Q[] = [];
let mockNext: (q: Q) => { data?: unknown; error?: unknown; count?: number } = () => ({ data: null, error: null });
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    const q: string[] = [`from:${t}`];
    mockLog.push(q);
    const chain: any = {};
    for (const m of ['select', 'in', 'not', 'eq', 'neq', 'is', 'limit', 'maybeSingle', 'single', 'update', 'delete', 'order', 'or', 'ilike', 'range', 'gte', 'gt', 'lt', 'upsert']) {
      chain[m] = jest.fn((...a: unknown[]) => { q.push(`${m}:${JSON.stringify(a)}`); return chain; });
    }
    chain.insert = jest.fn((row: unknown) => { q.push(`insert:${JSON.stringify(row)}`); return chain; });
    chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      try { return Promise.resolve(ok({ data: null, error: null, ...mockNext(q) })); } catch (e) { return bad ? bad(e) : Promise.reject(e); }
    };
    return chain;
  };
  return { supabase: { from: jest.fn(start), rpc: jest.fn(async () => ({ data: null, error: null })) } };
});
let mockCanOfficiate = true;
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  canOfficiateMatch: jest.fn(async () => mockCanOfficiate),
  isTournamentOrganiser: jest.fn(async () => true),
}));
jest.mock('../utils/scoringLease', () => ({
  ...jest.requireActual('../utils/scoringLease'),
  checkLease: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../utils/singles', () => ({
  ...jest.requireActual('../utils/singles'),
  pendingRankedOpponent: jest.fn(async () => ({ pending: false, opponentName: null })),
}));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket' })) }));
jest.mock('../utils/notify', () => ({
  notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn(),
  matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []),
}));

jest.mock('../utils/hubReadOnly', () => ({ hubRefusal: jest.fn(async () => null), hubHolderElsewhere: jest.fn(async () => null) }));
// eslint-disable-next-line import/first
import { applyDLS } from '../controllers/matchFeatures.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const MATCH = '22222222-2222-4222-8222-222222222222';
const res = () => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const call = async (body: object) => {
  const r = res();
  await applyDLS({ userId: ME, params: { id: MATCH }, query: {}, body, headers: { 'x-device-id': 'dev-1' }, get: () => 'dev-1', header: () => 'dev-1' } as never, r);
  return r;
};
// The phone cases' match: 2 overs a side, A 12; the chase 4/0 after 1 over (6 balls).
let live: any = {};
const match = (bBalls = 6) => ({
  id: MATCH, created_by: ME, umpire_id: null, status: 'live', tournament_id: null, format: 'T20', overs: 2,
  rules: { style: 'limited', overs: 2 }, toss_choice: 'bat',
  score_summary: { toss_winner_side: 'A', first_batting_side: 'A', A: { runs: 12, wickets: 0, balls: 12 }, B: { runs: 4, wickets: 0, balls: bBalls } },
});

// eslint-disable-next-line import/first
import * as cricketRules from '../utils/cricketRules';
// typed loosely so this file also compiles against the code before D-31 (its before-run then fails on behaviour)
type Sum = { dls_applied?: unknown; dls_overs?: unknown } | null;
const chaseOvers = (cricketRules as unknown as { chaseOvers: (o: number, s: Sum) => number }).chaseOvers;
const chaseBalls = (cricketRules as unknown as { chaseBalls: (o: number, s: Sum) => number }).chaseBalls;
const cricketStage = cricketRules.cricketStage as unknown as (a: Record<string, unknown>) => string;
// eslint-disable-next-line import/first
import { calculateDLSTarget, dlsInputProblem } from '../utils/dls';

const stored = () => {
  const w = mockLog.filter((q) => q.some((c) => c.startsWith('update:')));
  return w.length ? JSON.parse(w[w.length - 1].find((c) => c.startsWith('update:'))!.slice('update:'.length))[0].score_summary : null;
};
beforeEach(() => {
  mockLog = []; mockCanOfficiate = true; live = match();
  mockNext = (q) => (q[0] === 'from:matches' ? { data: live } : q[0] === 'from:match_participants' ? { data: [] } : { data: null });
});

describe('D-31 · the chase is cut to the calculator\'s overs', () => {
  test('applied with 1 over faced and 0.3 left: dls_overs = 1.5 (9 balls); the target by hand 10', async () => {
    const r = await call({ team1_score: 12, total_overs: 2, team2_overs_remaining: 0.5, team2_wickets: 0, team2_overs_faced: 1 });
    expect([r.statusCode, r.body.revisedTarget]).toEqual([200, 10]);
    expect(stored()).toMatchObject({ dls_applied: true, dls_target: 10, dls_overs: 1.5, dls_chaser: 'B' });
  });
  test('the faced overs the app sent are used (the match\'s own count may lag a queue): 1 faced on the app, 0.5 on the server', async () => {
    live = match(3);
    await call({ team1_score: 12, total_overs: 2, team2_overs_remaining: 0.5, team2_wickets: 0, team2_overs_faced: 1 });
    expect(stored().dls_overs).toBe(1.5);
  });
  test('L3 DB N3: a faced count below the balls the server has seen is raised to them (the cut can\'t fall below them)', async () => {
    live = match(6); // the server has 6 balls of the chase
    await call({ team1_score: 12, total_overs: 2, team2_overs_remaining: 0.5, team2_wickets: 0, team2_overs_faced: 0.5 });
    expect(stored().dls_overs).toBe(1.5); // 1 over seen + 0.3 left (not 0.3 + 0.3)
  });
  test('chaseOvers / chaseBalls: the cut once a target is applied; the match\'s overs otherwise; never more than the match', () => {
    expect([chaseOvers(2, null), chaseBalls(2, null)]).toEqual([2, 12]);
    expect(chaseBalls(2, { dls_applied: true, dls_overs: 1.5 })).toBe(9);
    expect(chaseBalls(2, { dls_applied: false, dls_overs: 1.5 })).toBe(12); // a preview stores nothing; an unapplied one doesn't cut
    expect(chaseBalls(2, { dls_applied: true, dls_overs: 5 })).toBe(12);
    expect(chaseBalls(2, { dls_applied: true, dls_overs: 8 / 6 })).toBe(8);
  });
  test('the end-of-match rule: 8/0 after 9 balls with target 10 is over on a cut chase (was still "chase" at 9 of 12)', () => {
    const base = { first: { runs: 12, wickets: 0, balls: 12 }, chase: { runs: 8, wickets: 0, balls: 9 }, overs: 2, firstAllOut: 10, chaseAllOut: 10, dlsTarget: 10 };
    expect(cricketStage({ ...base, chaseBalls: 9 })).toBe('over');
    expect(cricketStage({ ...base, chaseBalls: null })).toBe('chase');
    expect(cricketStage({ ...base, chase: { runs: 8, wickets: 0, balls: 7 }, chaseBalls: 9 })).toBe('chase');
  });
});

describe('D-32 · 0 overs remaining gives the par score', () => {
  // By hand (resources 100·(1 − 0.96^overs), no wickets): r1 = R(2) = 7.84. Stopped after 1 over with 1 left, none to come:
  // lost = R(1) − R(0) = 4.00 → r2 = 3.84 → ceil(12 × 3.84 / 7.84) + 1 = ceil(5.878) + 1 = 7 → par 6: A won by 2 runs (DLS).
  test('allowed once the chase has started: target 7 (par 6) by hand; stored with the chase cut where it stopped', async () => {
    expect(dlsInputProblem({ team1Score: 12, totalOvers: 2, team2OversLeft: 0, team2Wickets: 0, team2OversFaced: 1 })).toBeNull();
    expect(calculateDLSTarget(12, 2, 0, 0, 1, 10).revisedTarget).toBe(7);
    const r = await call({ team1_score: 12, total_overs: 2, team2_overs_remaining: 0, team2_wickets: 0, team2_overs_faced: 1 });
    expect([r.statusCode, r.body.revisedTarget]).toEqual([200, 7]);
    expect(stored()).toMatchObject({ dls_target: 7, dls_overs: 1 });
    // the chase (4 in 6 balls) is over on the cut: decided on the target
    expect(cricketStage({ first: { runs: 12, wickets: 0, balls: 12 }, chase: { runs: 4, wickets: 0, balls: 6 }, overs: 2, firstAllOut: 10, chaseAllOut: 10, dlsTarget: 7, chaseBalls: chaseBalls(2, stored()) })).toBe('over');
  });
  test('a chase that never started: still refused, with the way on', async () => {
    const words = 'No overs remain and Team 2 hasn’t faced a ball — there is no chase to decide. End it as no result, or award it.';
    expect(dlsInputProblem({ team1Score: 12, totalOvers: 2, team2OversLeft: 0, team2Wickets: 0, team2OversFaced: 0 })).toBe(words);
    live = match(0);
    const r = await call({ team1_score: 12, total_overs: 2, team2_overs_remaining: 0, team2_wickets: 0, team2_overs_faced: 0 });
    expect([r.statusCode, r.body.error]).toEqual([400, words]);
  });
});
