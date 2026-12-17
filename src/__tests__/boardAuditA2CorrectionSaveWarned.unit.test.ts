/**
 * Board audit round 1, A2 (17 Dec 2026) · CH-020 (b) at the SAVE. Dipak's rule: a correction after a later round is
 * paired shows a clear warning (what changes, which games) BEFORE it is saved — also when the later round was paired
 * AFTER the correction was opened (round 1 had a board still playing: the correction opened with no warning, the last
 * board finished, round 2 was paired on the old result, then the organiser saved the correction on the pad: saved,
 * never warned). Now the save (End match on the corrected match) is refused — 409 LATER_ROUNDS_PAIRED with what
 * changes and the games affected, nothing written — unless the organiser has seen it (`later_rounds_ok`), or it is the
 * very warning they saw when they opened the correction. The open correction's banner shows the warning that holds now.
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
jest.mock('../utils/swissCorrectionImpact', () => ({
  ...jest.requireActual('../utils/swissCorrectionImpact'), correctionImpactOf: jest.fn(async () => mockImpact),
  // round 2: the save reads the impact with the pairing state it holds (the fence); here, through the mocked impact above
  correctionImpactRead: jest.fn(async (m: unknown) => ({ impact: await (require('../utils/swissCorrectionImpact') as { correctionImpactOf: (x: unknown) => Promise<unknown> }).correctionImpactOf(m), tournamentId: null, state: null })),
}));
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

test('round 2 paired AFTER the correction was opened (no warning then): the save is refused with the warning, nothing written', async () => {
  mockImpact = r2;
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true });
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('LATER_ROUNDS_PAIRED');
  expect(r.body.impact.lines).toEqual(r2.lines);
  expect(r.body.error).toContain('Round 2 · Board 1 · Anand v Gukesh');
  expect(writes()).toEqual([]);
  expect(mockRpc).not.toHaveBeenCalled();
});

test('opened with round 2’s warning, then round 3 was paired: refused again (what was seen is not what holds now)', async () => {
  before = { later: r2.lines, later_key: impactKey(r2) };
  mockImpact = { ...r2, later_rounds: [2, 3], games: [...r2.games, { round: 3, board: 2, a: 'Carlsen', b: 'Ding', status: 'not started', stage: 'swiss' }],
    lines: ['Rounds 2 and 3 are already paired, using this game’s old result. …', r2.lines[1], 'Games affected: … Round 3 · Board 2 · Carlsen v Ding (not started).'] };
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true });
  expect([r.statusCode, r.body.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
  expect(r.body.impact.later_rounds).toEqual([2, 3]);
  expect(writes()).toEqual([]);
});

test('seen now ("Save it anyway": later_rounds_ok) → not refused for the later rounds', async () => {
  mockImpact = r2;
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true, later_rounds_ok: true });
  expect(impactOf()).toHaveBeenCalled();
  expect(r.body?.code).not.toBe('LATER_ROUNDS_PAIRED');
});

test('the very warning seen when it was opened (a later game has started since: not a new pairing) → not asked again', async () => {
  before = { later: r2.lines, later_key: impactKey(r2) };
  mockImpact = { ...r2, games: [{ ...r2.games[0], status: 'in play' }], lines: [r2.lines[0], r2.lines[1], 'Games affected: Round 2 · Board 1 · Anand v Gukesh (in play).'] };
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true });
  expect(impactOf()).toHaveBeenCalled();
  expect(r.body?.code).not.toBe('LATER_ROUNDS_PAIRED');
});

test('control: nothing later paired → not refused', async () => {
  mockImpact = null;
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true });
  expect(impactOf()).toHaveBeenCalled();
  expect(r.body?.code).not.toBe('LATER_ROUNDS_PAIRED');
});

test('the open correction’s banner shows the warning that holds NOW, and that it is new', async () => {
  mockImpact = r2;
  const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
  await getCorrection({ userId: ME, params: { id: MATCH } } as any, r);
  expect(r.body.correction.later).toEqual(r2.lines);
  expect(r.body.correction.later_new).toBe(true);
  before = { later: r2.lines, later_key: impactKey(r2) };
  await getCorrection({ userId: ME, params: { id: MATCH } } as any, r);
  expect(r.body.correction.later_new).toBe(false);
});

test('a waiting round re-paired on the desk after the correction was opened (same round, other games): asked again', async () => {
  const d = { ...r2, later_rounds: [], draft_round: 2, games: [{ round: 2, board: 1, a: 'Anand', b: 'Gukesh', status: 'waiting to publish', stage: 'draft' }],
    lines: ['Round 2 is waiting on the Pairings desk, paired with the old result. It is not paired again: check it there before you publish it.', r2.lines[1], 'Games affected: Round 2 · Board 1 · Anand v Gukesh (waiting to publish).'] };
  before = { later: d.lines, later_key: impactKey(d) };
  // the arbiter swapped boards on the desk: Anand now plays Ding on board 2
  mockImpact = { ...d, games: [{ round: 2, board: 2, a: 'Anand', b: 'Ding', status: 'waiting to publish', stage: 'draft' }], lines: [d.lines[0], d.lines[1], 'Games affected: Round 2 · Board 2 · Anand v Ding (waiting to publish).'] };
  const r = await call({ winner_side: 'B', winner_team_id: TB, idempotent: true });
  expect([r.statusCode, r.body?.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
  expect(r.body.error).toContain('Board 2 · Anand v Ding');
  expect(writes()).toEqual([]);
});

test('opening a correction past the warning keeps what was shown as a key, so a later game merely starting is not asked again', async () => {
  mockImpact = r2;
  mockNext = (q) => {
    if (q[0] === 'from:matches') return { data: q.some((c) => c.startsWith('maybeSingle') || c.startsWith('single')) ? { ...match } : [] }; // a copy: the save marks it live
    if (q[0] === 'from:tournament_changes') return { data: q.some((c) => c.startsWith('insert:')) ? { id: 'c-new' } : null };
    if (q[0] === 'from:tournaments') return { data: { id: 'T', format: 'swiss', settings: {} } };
    return { data: [] };
  };
  const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
  await startCorrection({ userId: ME, params: { id: MATCH }, body: { reason: 'wrong winner', later_rounds_ok: true } } as any, r);
  expect(r.statusCode).toBe(200);
  const ins = mockLog.find((q) => q[0] === 'from:tournament_changes' && q.some((c) => c.startsWith('insert:')))!;
  const row = JSON.parse(ins.find((c) => c.startsWith('insert:'))!.slice('insert:'.length)) as { before: { later?: string[]; later_key?: string } };
  expect(row.before.later).toEqual(r2.lines);
  expect(row.before.later_key).toBe(impactKey(r2));
});
