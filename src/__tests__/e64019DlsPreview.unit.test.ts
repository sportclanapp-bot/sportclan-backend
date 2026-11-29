/**
 * E64-019 (E2E cricket 64, 29 Nov 2026) · pressing Calculate in the DLS calculator applied DLS:
 * a chase that simply reached its target was recorded "won … (DLS)". preview: true now only calculates;
 * applying is a second, explicit call. An older app (no flag) applies as it always did.
 * Harness copied from phase4K1F1Matches.
 * resolves to mockNext(q).
 */
import fs from 'fs';
import path from 'path';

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
const live = {
  id: MATCH, created_by: ME, umpire_id: null, status: 'live', tournament_id: null, format: 'T20', overs: 4,
  rules: { style: 'limited', overs: 4 }, toss_choice: 'bat',
  score_summary: { toss_winner_side: 'A', first_batting_side: 'A', A: { runs: 22, wickets: 1, balls: 24 }, B: { runs: 5, wickets: 0, balls: 6 } },
};
const writes = () => mockLog.filter((q) => q.some((c) => /^(insert|update|upsert|delete):/.test(c)));
const body = { team1_score: 22, total_overs: 4, team2_overs_remaining: 3, team2_wickets: 0, team2_overs_faced: 1 };

beforeEach(() => {
  mockLog = [];
  mockCanOfficiate = true;
  mockNext = (q) => (q[0] === 'from:matches' ? { data: live } : q[0] === 'from:match_participants' ? { data: [] } : { data: null });
});

describe('E64-019 the DLS calculator previews; applying is a separate step', () => {
  test('preview: true answers the revised target and writes nothing', async () => {
    const r = await call({ ...body, preview: true });
    expect(r.statusCode).toBe(200);
    expect(r.body.revisedTarget).toBeGreaterThan(0);
    expect(r.body.applied).toBe(false);
    expect(writes()).toHaveLength(0);
  });

  test('without preview (the confirm, or an older app) it stores the target and says so', async () => {
    const r = await call(body);
    expect(r.statusCode).toBe(200);
    expect(r.body.applied).toBe(true);
    const w = writes();
    expect(w).toHaveLength(1);
    const upd = JSON.parse(w[0].find((c) => c.startsWith('update:'))!.slice('update:'.length))[0];
    expect(upd.score_summary.dls_applied).toBe(true);
    expect(upd.score_summary.dls_target).toBe(r.body.revisedTarget);
  });

  // E64 gaps G-07 (audit M12): the target itself, worked out by hand (not by calculateDLSTarget):
  // resources = 100 × (1 − 0.96^overs) × 1.0 (no wickets). Team 1: 22 in 4 overs → r1 = 15.0653.
  //  · 3 overs left when play stopped, all 3 still to play: nothing lost → 22 + 1 = 23 (the normal target).
  //  · stopped with 3 left, resumed with 1: lost = r(3) − r(1) = 11.5264 − 4 = 7.5264 → r2 = 7.5389,
  //    ratio 0.50042 → ceil(22 × 0.50042) + 1 = ceil(11.009) + 1 = 13.
  test('the revised target, by hand: 23 with nothing lost, 13 with two of the three overs lost', async () => {
    expect((await call({ ...body, preview: true })).body.revisedTarget).toBe(23);
    expect((await call({ ...body, team2_overs_remaining: 1, preview: true })).body.revisedTarget).toBe(13);
  });

  test('preview and apply give the same target', async () => {
    const p = await call({ ...body, preview: true });
    const a = await call(body);
    expect(p.body.revisedTarget).toBe(a.body.revisedTarget);
  });

  test('a preview is still checked: impossible numbers → 400, someone who can’t score → 403', async () => {
    expect((await call({ ...body, total_overs: 0, preview: true })).statusCode).toBe(400);
    mockCanOfficiate = false;
    expect((await call({ ...body, preview: true })).statusCode).toBe(403);
    expect(writes()).toHaveLength(0);
  });

  test('preview must be exactly true: "true" or 1 is not a preview (an old app never sends it)', async () => {
    expect((await call({ ...body, preview: 'true' })).body.applied).toBe(true);
  });
});
