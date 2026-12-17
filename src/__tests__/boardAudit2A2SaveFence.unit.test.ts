/**
 * Board audit round 2 (17 Dec 2026) · the A2 race closed: the save's gate reads the later rounds, then the walk-back claims
 * the match (it reads unfinished: nothing new is paired from it) and FENCES the pairing state the gate checked. A round
 * paired in between (the gate's read and the claim) fails the fence: the match goes back exactly as it was and the save
 * is refused with what holds now (409 LATER_ROUNDS_PAIRED, at: 'save') — never saved unasked. And R1's sibling: the open
 * correction's banner says the later rounds couldn't be checked (a failed read is never "nothing later").
 */
type Q = string[];
let mockLog: Q[] = [];
let mockNext: (q: Q) => { data?: unknown; error?: unknown; count?: number } = () => ({ data: null, error: null });
const mockRpc = jest.fn(async (..._a: unknown[]): Promise<any> => ({ data: null, error: null }));
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    const q: string[] = [`from:${t}`];
    mockLog.push(q);
    const chain: any = {};
    for (const m of ['select', 'in', 'not', 'eq', 'neq', 'is', 'limit', 'maybeSingle', 'single', 'update', 'delete', 'order', 'or', 'ilike', 'range', 'gte', 'gt', 'lt', 'lte', 'upsert']) {
      chain[m] = jest.fn((...a: unknown[]) => { q.push(`${m}:${JSON.stringify(a)}`); return chain; });
    }
    chain.insert = jest.fn((row: unknown) => { q.push(`insert:${JSON.stringify(row)}`); return chain; });
    chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      try { return Promise.resolve(ok({ data: null, error: null, ...mockNext(q) })); } catch (e) { return bad ? bad(e) : Promise.reject(e); }
    };
    return chain;
  };
  return { supabase: { from: jest.fn(start), rpc: (...a: unknown[]) => mockRpc(...a) } };
});
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  canOfficiateMatch: jest.fn(async () => true), canDefault: jest.fn(async () => true), canGiveWalkover: jest.fn(async () => true),
  isTournamentOrganiser: jest.fn(async () => true),
}));
jest.mock('../utils/correctionMask', () => ({ ...jest.requireActual('../utils/correctionMask'), correctionEditor: jest.fn(async () => true), seesCorrection: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess', allows_draw: true })) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined) }));
jest.mock('../controllers/tournaments.controller', () => ({
  ...jest.requireActual('../controllers/tournaments.controller'),
  advanceTournamentWinner: jest.fn(async () => undefined), recrownAfterVoidChange: jest.fn(async () => undefined),
}));
// The impact itself is CH-020's (its own tests): here, what holds now.
let mockImpact: unknown = null;
let mockFenceOk = true;
let mockImpactFails = false;
jest.mock('../utils/swissCorrectionImpact', () => {
  const actual = jest.requireActual('../utils/swissCorrectionImpact');
  const impact = async () => { if (mockImpactFails) throw new actual.ImpactReadError('the later rounds', { message: 'read failed' }); return mockImpact; };
  return {
    ...actual, correctionImpactOf: jest.fn(impact),
    // the save's read carries the pairing state it checked; the fence lands only while that state holds
    correctionImpactRead: jest.fn(async () => ({ impact: await impact(), tournamentId: 'T', state: 'S0' })),
    fenceSwissPairings: jest.fn(async () => mockFenceOk),
  };
});
// eslint-disable-next-line import/first
import { completeMatch, getCorrection, startCorrection } from '../controllers/matches.controller';
// (required when used, so the code before the fix fails each test alone, not the file)
const impactKey = (x: unknown): string => ((require('../utils/swissCorrectionImpact') as { impactKey?: (y: unknown) => string }).impactKey ?? (() => 'none'))(x);

// the gate was reached (the impact read at the save): a 'not asked' test is not passed by never getting there
const impactOf = () => (require('../utils/swissCorrectionImpact') as { correctionImpactOf: jest.Mock }).correctionImpactOf;
const ME = '11111111-1111-4111-8111-111111111111';
const MATCH = '22222222-2222-4222-8222-222222222222';
const TA = '44444444-4444-4444-8444-444444444444';
const TB = '55555555-5555-4555-8555-555555555555';
const r2 = {
  round: 1, later_rounds: [2], draft_round: null, knockout: false,
  games: [{ round: 2, board: 1, a: 'Anand', b: 'Gukesh', status: 'not started', stage: 'swiss' }],
  lines: ['Round 2 is already paired, using this game’s old result. Those pairings stay as they are — they are not paired again.',
    'What changes: Anand’s and Carlsen’s points and places in the table, and the tie-breaks (Buchholz) of everyone who has played them.',
    'Games affected: Round 2 · Board 1 · Anand v Gukesh (not started).'],
};
const call = async (body: object) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await completeMatch({ userId: ME, params: { id: MATCH }, query: {}, body, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const writes = () => mockLog.filter((q) => q.some((c) => /^(update|upsert|insert|delete):/.test(c)));
let before: Record<string, unknown> = {};
const match = { id: MATCH, created_by: ME, umpire_id: null, status: 'completed', team_a_id: TA, team_b_id: TB, sport_id: 's', is_ranked: false,
  tournament_id: 'T', round: 1, bracket: null, next_match_id: null, group_label: null, team_a_name: 'Anand', team_b_name: 'Carlsen', winner_team_id: TA,
  score_summary: { chess: { reason: 'checkmate' } }, voided_at: null, completed_at: new Date().toISOString(), rules: { v: 1 } };
beforeEach(() => {
  mockLog = []; mockRpc.mockClear(); mockImpact = null; before = {}; impactOf().mockClear();
  mockNext = (q) => {
    if (q[0] === 'from:matches') return { data: q.some((c) => c.startsWith('maybeSingle') || c.startsWith('single')) ? { ...match } : [] }; // a copy: the save marks it live
    if (q[0] === 'from:tournament_changes') return { data: { id: 'c1', tournament_id: 'T', before: { match, events: [], rating_history: [], ...before }, reason: 'wrong winner', actor_id: ME, created_at: match.completed_at } };
    if (q[0] === 'from:tournaments') return { data: { id: 'T', format: 'swiss', settings: {} } };
    if (q[0] === 'from:match_events') return { data: [], count: 0 };
    return { data: null };
  };
});


const swissImpact = () => require('../utils/swissCorrectionImpact') as { fenceSwissPairings: jest.Mock };
const claimable = () => {
  const plain = mockNext;
  mockNext = (q) => (q[0] === 'from:matches' && q.some((c) => c.startsWith('update:')) && !q.some((c) => c.includes('"status":"completed"')) ? { data: [{ id: MATCH }] } : plain(q));
};
beforeEach(() => { mockFenceOk = true; mockImpactFails = false; swissImpact().fenceSwissPairings.mockClear(); });

test('a round paired between the gate\'s read and the claim → the match goes back as it was; 409 LATER_ROUNDS_PAIRED at the save', async () => {
  claimable();
  mockFenceOk = false;
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true, later_rounds_ok: false });
  expect(swissImpact().fenceSwissPairings).toHaveBeenCalledWith('T', 'S0');
  expect([r.statusCode, r.body?.code, r.body?.at]).toEqual([409, 'LATER_ROUNDS_PAIRED', 'save']);
  // put back: completed, the old winner — and nothing of the correction's undo (ratings, slots) was done
  const back = mockLog.find((q) => q[0] === 'from:matches' && q.some((c) => c.startsWith('update:') && c.includes('"status":"completed"')));
  expect(back?.find((c) => c.startsWith('update:'))).toContain(`"winner_team_id":"${TA}"`);
  expect(mockRpc).not.toHaveBeenCalled();
});

test('control: the fence lands (nothing paired since) → the save goes on', async () => {
  claimable();
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true });
  expect(swissImpact().fenceSwissPairings).toHaveBeenCalledWith('T', 'S0');
  expect(r.body?.code).not.toBe('LATER_ROUNDS_PAIRED');
});

test('the save\'s later-rounds read fails → 503, nothing saved (never "nothing later")', async () => {
  mockImpactFails = true;
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true });
  expect([r.statusCode, r.body?.code]).toEqual([503, 'IMPACT_READ_FAILED']);
  expect(writes()).toEqual([]);
});

test('the open correction\'s banner: the later rounds couldn\'t be checked → said, never shown as "nothing later"', async () => {
  mockImpactFails = true;
  const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
  await getCorrection({ userId: ME, params: { id: MATCH } } as any, r);
  expect(r.statusCode).toBe(200);
  expect((r.body.correction.later ?? []).join(' ')).toContain('couldn’t be checked');
});

test('the open correction itself can\'t be read → the save is refused (503), never taken as "no correction open"', async () => {
  const plain = mockNext;
  mockNext = (q) => (q[0] === 'from:tournament_changes' ? { data: null, error: { message: 'read failed' } } : plain(q));
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true });
  expect(r.statusCode).toBe(503);
  expect(writes()).toEqual([]);
});
