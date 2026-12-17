/**
 * Dipak, 17 Dec 2026 (decision 1) · Void, Restore, Replace, a decision (replay / result stands / awarded) and a
 * mid-event points adjustment (added or taken off) in a Swiss ask exactly as a result correction does when later rounds
 * are already paired: 409 LATER_ROUNDS_PAIRED (the impact, `at`) with nothing written until `later_rounds_ok: true`;
 * a failed read is 503 IMPACT_READ_FAILED with nothing written; a pairing landing between the gate's read and its fence
 * is asked about, never written over.
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
let db = fakeDb();
/** return an error to fail a read */
let failRead: ((table: string, op: Op, cols: string) => boolean) | null = null;
/** run once before the next tournaments update (the fence) */
let beforeFence: (() => void) | null = null;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/follows', () => ({ ...jest.requireActual('../utils/follows'), notifyFollowers: jest.fn(async () => undefined), resultFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), canOfficiateMatch: jest.fn(async () => true) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess', allows_draw: true })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'chess') }));
jest.mock('../controllers/tournaments.controller', () => ({
  ...jest.requireActual('../controllers/tournaments.controller'),
  advanceTournamentWinner: jest.fn(async () => undefined), recrownAfterVoidChange: jest.fn(async () => undefined),
}));
// eslint-disable-next-line import/first
import { unvoidMatch, voidMatch } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { replaceVoidedMatch } from '../controllers/matchReplace.controller';
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';
// eslint-disable-next-line import/first
import { addPointsAdjustment, removePointsAdjustment } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { adjustmentImpact, GATE_MATCH_COLS, type ImpactMatch } from '../utils/swissCorrectionImpact';
// eslint-disable-next-line import/first
import { decideQuestion } from '../controllers/questions.controller';

const T = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const S = '99999999-9999-4999-8999-999999999999';
const M = '11111111-1111-4111-8111-111111111111';
const p = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const nm = (i: number) => ['Anand', 'Carlsen', 'Gukesh', 'Humpy'][i - 1]!;
const ADJ = { id: 'adj-1', team_id: p(1), points: -1, reason: 'Late arrival', at: '2026-12-16T00:00:00Z', by: ORG };

type Path = 'void' | 'unvoid' | 'replace' | 'decide_replay' | 'decide_stands' | 'decide_awarded' | 'points_adjust' | 'points_unadjust';
const PATHS: Path[] = ['void', 'unvoid', 'replace', 'decide_replay', 'decide_stands', 'decide_awarded', 'points_adjust', 'points_unadjust'];
const isPoints = (x: Path) => x.startsWith('points');

const game = (id: string, round: number, no: number, a: number, b: number, over: Record<string, unknown> = {}) => ({
  id, sport_id: S, tournament_id: T, created_by: ORG, umpire_id: null, scorer_id: null, round, match_no: no, bracket: null, group_label: null,
  team_a_id: p(a), team_b_id: p(b), team_a_name: nm(a), team_b_name: nm(b), status: 'scheduled', winner_team_id: null, score_summary: {},
  voided_at: null, replaced_by: null, next_match_id: null, next_slot: null, loser_next_match_id: null, loser_next_slot: null,
  is_ranked: false, rules: {}, scheduled_at: '2026-12-20T04:30:00Z', completed_at: null, ...over,
});

/** The round-1 game in the state each action needs. */
const target = (path: Path) => {
  const now = new Date().toISOString();
  const done = { status: 'completed', winner_team_id: p(1), completed_at: now, score_summary: { A: { score: 1 }, B: { score: 0 } } };
  if (path === 'void') return done;
  if (path === 'unvoid' || path === 'replace') return { ...done, voided_at: now, void_reason: 'Wrong result' };
  if (path.startsWith('decide')) return { status: 'abandoned', score_summary: { A: { score: 1 }, B: { score: 0 } } };
  return done;
};

/** later: round 2 is paired. */
const seed = (path: Path, { later = true, format = 'swiss' } = {}) => {
  failRead = null; beforeFence = null;
  db = fakeDb({
    sports: [{ id: S, slug: 'chess', is_active: true }],
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: S, format, created_by: ORG, organizer_id: ORG, status: 'live', entry_kind: 'singles', tiebreaker_rules: ['buchholz'],
      settings: { v: 1, rev: 'r0', swiss: { rounds: 4, paired: later ? 2 : 1, tpn: [1, 2, 3, 4].map(p) }, ...(path === 'points_unadjust' ? { pointAdjustments: [ADJ] } : {}) } }],
    tournament_entries: [1, 2, 3, 4].map((i) => ({ id: `e${i}`, tournament_id: T, team_id: p(i), status: 'approved', team: { id: p(i), name: nm(i) } })),
    matches: [
      game(M, 1, 0, 1, 2, target(path)),
      game('m-r1-b', 1, 1, 3, 4, { status: 'completed', winner_team_id: p(3), completed_at: new Date().toISOString() }),
      ...(later ? [game('m-r2-a', 2, 0, 1, 3), game('m-r2-b', 2, 1, 4, 2)] : []),
    ],
    tournament_organisers: [], match_participants: [],
  }, {
    jsonPaths: true,
    fail: (t, op, q) => {
      if (t === 'tournaments' && op === 'update' && beforeFence) { const f = beforeFence; beforeFence = null; f(); }
      return failRead?.(t, op, q.cols ?? '') ? { message: 'read failed', code: '57014' } : null;
    },
  });
};

const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const act = async (path: Path, extra: Record<string, unknown> = {}, query: Record<string, string> = {}) => {
  const r = res();
  const req = (params: Record<string, string>, body: Record<string, unknown>) => ({ userId: ORG, params, body: { ...body, ...extra }, query, headers: {}, get: () => undefined, header: () => undefined }) as any;
  if (path === 'void') await voidMatch(req({ id: M }, { reason: 'Wrong winner' }), r);
  else if (path === 'unvoid') await unvoidMatch(req({ id: M }, {}), r);
  else if (path === 'replace') await replaceVoidedMatch(req({ id: M }, {}), r);
  else if (path === 'decide_replay') await decideMatch(req({ id: M }, { decision: 'replay', reason: 'Power cut' }), r);
  else if (path === 'decide_stands') await decideMatch(req({ id: M }, { decision: 'stands', reason: 'Power cut' }), r);
  else if (path === 'decide_awarded') await decideMatch(req({ id: M }, { decision: 'awarded', reason: 'No-show', winner_side: 'B', score: { A: 0, B: 1 } }), r);
  else if (path === 'points_adjust') await addPointsAdjustment(req({ id: T }, { team_id: p(1), points: -2, reason: 'Phone rang' }), r);
  else await removePointsAdjustment(req({ id: T, adjId: ADJ.id }, {}), r);
  return r;
};

const tm = () => db.t('matches').find((m) => m.id === M)!;
const settings = () => db.t('tournaments')[0]!.settings;
const writes = () => db.log.filter((w) => ['insert', 'update', 'delete'].includes(w.op));

/** The action's own write has not happened. */
const expectNotDone = (path: Path, matchCount: number) => {
  if (path === 'void') expect(tm().voided_at).toBeNull();
  else if (path === 'unvoid') expect(tm().voided_at).toEqual(expect.any(String));
  else if (path === 'replace') { expect(tm().replaced_by).toBeNull(); expect(db.t('matches')).toHaveLength(matchCount); }
  else if (path.startsWith('decide')) { expect(tm().status).toBe('abandoned'); expect(tm().score_summary.decision).toBeUndefined(); }
  else if (path === 'points_adjust') expect(settings().pointAdjustments).toBeUndefined();
  else expect(settings().pointAdjustments).toEqual([ADJ]);
};
/** …and here it has. */
const expectDone = (path: Path, matchCount: number) => {
  if (path === 'void') expect(tm().voided_at).toEqual(expect.any(String));
  else if (path === 'unvoid') expect(tm().voided_at).toBeNull();
  else if (path === 'replace') {
    expect(db.t('matches')).toHaveLength(matchCount + 1);
    expect(tm().replaced_by).toEqual(expect.any(String));
    expect(db.t('matches').find((m) => m.id === tm().replaced_by)).toMatchObject({ status: 'scheduled', round: 1, team_a_id: p(1), team_b_id: p(2) });
  } else if (path === 'decide_replay') { expect(tm().status).toBe('scheduled'); expect(tm().score_summary.decision.kind).toBe('replay'); }
  else if (path === 'decide_stands') { expect([tm().status, tm().winner_team_id]).toEqual(['completed', p(1)]); expect(tm().score_summary.decision.kind).toBe('stands'); }
  else if (path === 'decide_awarded') { expect([tm().status, tm().winner_team_id, tm().result_type]).toEqual(['completed', p(2), 'awarded']); }
  else if (path === 'points_adjust') expect(settings().pointAdjustments).toEqual([expect.objectContaining({ team_id: p(1), points: -2 })]);
  else expect(settings().pointAdjustments).toBeUndefined();
};

describe.each(PATHS)('%s', (path) => {
  test('Swiss with round 2 paired → 409 LATER_ROUNDS_PAIRED with the impact; nothing written', async () => {
    seed(path);
    const n = db.t('matches').length;
    const r = await act(path);
    expect([r.statusCode, r.body.code, r.body.at]).toEqual([409, 'LATER_ROUNDS_PAIRED', path]);
    expect(r.body.impact.later_rounds).toEqual([2]);
    expect(r.body.impact.lines.length).toBeGreaterThan(0);
    expect(r.body.impact.lines.join(' ')).toContain('Round 2 is already paired');
    expect(r.body.impact.lines.join(' ')).toContain('Round 2 · Board 1 · Anand v Gukesh');
    expect(r.body.error).toBe(r.body.impact.lines.join(' '));
    expectNotDone(path, n);
    expect(writes()).toEqual([]);
  });

  test('…with later_rounds_ok: true → goes through, the pairings fenced', async () => {
    seed(path);
    const n = db.t('matches').length;
    const r = await act(path, { later_rounds_ok: true });
    expect([r.statusCode, r.body.code]).toEqual([200, undefined]);
    expectDone(path, n);
    expect(settings().swiss.fence).toEqual(expect.any(String));
    expect(settings().swiss.paired).toBe(2);
  });

  test('control: nothing later paired → goes through without asking', async () => {
    seed(path, { later: false });
    const n = db.t('matches').length;
    const r = await act(path);
    expect([r.statusCode, r.body.code]).toEqual([200, undefined]);
    expectDone(path, n);
  });

  test('control: a league (not a Swiss) with a round 2 → goes through without asking, nothing fenced', async () => {
    seed(path, { format: 'league' });
    const n = db.t('matches').length;
    const r = await act(path);
    expect([r.statusCode, r.body.code]).toEqual([200, undefined]);
    expectDone(path, n);
    expect(settings().swiss.fence).toBeUndefined();
  });

  const reads: Array<[string, (t: string, op: Op, cols: string) => boolean]> = [
    ['the tournament', (t, op, cols) => t === 'tournaments' && op === 'select' && cols.includes('tiebreaker_rules')],
    ['the games', (t, op, cols) => t === 'matches' && op === 'select' && cols.startsWith('id, round, match_no, bracket, status')],
    ...(isPoints(path) ? [] : [['the game itself', (t: string, op: Op, cols: string) => t === 'matches' && op === 'select' && cols === GATE_MATCH_COLS] as [string, (t: string, op: Op, cols: string) => boolean]]),
    ...(path === 'points_unadjust' ? [['the adjustments', (t: string, op: Op, cols: string) => t === 'tournaments' && op === 'select' && cols === 'settings'] as [string, (t: string, op: Op, cols: string) => boolean]] : []),
    // the points guard's own read of the tournament (a failed read was "not found", 404)
    ...(isPoints(path) ? [['the tournament (points guard)', (t: string, op: Op, cols: string) => t === 'tournaments' && op === 'select' && cols === 'id, name, format, status'] as [string, (t: string, op: Op, cols: string) => boolean]] : []),
  ];
  test.each(reads)('the read of %s fails → 503, nothing written (even with later_rounds_ok)', async (what, fails) => {
    seed(path);
    const n = db.t('matches').length;
    failRead = fails;
    const r = await act(path, { later_rounds_ok: true });
    // the adjustments read is the controller's own (mustRead), the rest are the gate's
    expect([r.statusCode, r.body.code]).toEqual([503, what === 'the adjustments' || what === 'the tournament (points guard)' ? 'READ_FAILED' : 'IMPACT_READ_FAILED']);
    expectNotDone(path, n);
    expect(writes()).toEqual([]);
  });

  test('fence race: round 2 published between the gate\'s read and its fence → 409 with what stands now; not done', async () => {
    seed(path, { later: false });
    const n = db.t('matches').length;
    beforeFence = () => {
      db.t('matches').push(game('m-r2-a', 2, 0, 1, 3), game('m-r2-b', 2, 1, 4, 2));
      db.t('tournaments')[0]!.settings = { ...settings(), rev: 'r-pub', swiss: { ...settings().swiss, paired: 2 } };
    };
    const r = await act(path);
    expect([r.statusCode, r.body.code, r.body.at]).toEqual([409, 'LATER_ROUNDS_PAIRED', path]);
    expect(r.body.impact.later_rounds).toEqual([2]);
    expectNotDone(path, n + 2);
    expect(settings().swiss.fence).toBeUndefined();
  });
});

test('fence race with later_rounds_ok: round 3 published since the read → asked again naming rounds 2 and 3; not voided', async () => {
  seed('void');
  beforeFence = () => {
    db.t('matches').push(game('m-r3-a', 3, 0, 1, 4), game('m-r3-b', 3, 1, 2, 3));
    db.t('tournaments')[0]!.settings = { ...settings(), rev: 'r-pub', swiss: { ...settings().swiss, paired: 3 } };
  };
  const r = await act('void', { later_rounds_ok: true });
  expect([r.statusCode, r.body.code, r.body.impact.later_rounds]).toEqual([409, 'LATER_ROUNDS_PAIRED', [2, 3]]);
  expect(tm().voided_at).toBeNull();
});

test('fence race with nothing later to show → 409 PAIRINGS_CHANGED; not voided', async () => {
  seed('void', { later: false });
  beforeFence = () => { db.t('tournaments')[0]!.settings = { ...settings(), rev: 'r-redraw', swiss: { ...settings().swiss, paired: 0 } }; };
  const r = await act('void');
  expect([r.statusCode, r.body.code, r.body.at]).toEqual([409, 'PAIRINGS_CHANGED', 'void']);
  expect(tm().voided_at).toBeNull();
  expect(settings().swiss.fence).toBeUndefined();
});

test('only the boolean true is taken as seen: "true" is still asked', async () => {
  seed('void');
  const r = await act('void', { later_rounds_ok: 'true' });
  expect([r.statusCode, r.body.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
  expect(tm().voided_at).toBeNull();
});

describe('points_unadjust: a DELETE carries the consent in the query', () => {
  test('?later_rounds_ok=1 → taken off, the pairings fenced', async () => {
    seed('points_unadjust');
    const r = await act('points_unadjust', {}, { later_rounds_ok: '1' });
    expect([r.statusCode, r.body.code]).toEqual([200, undefined]);
    expect(settings().pointAdjustments).toBeUndefined();
    expect(settings().swiss.fence).toEqual(expect.any(String));
  });

  test.each(['0', 'false', ''])('?later_rounds_ok=%j is not consent → 409, still there', async (v) => {
    seed('points_unadjust');
    const r = await act('points_unadjust', {}, { later_rounds_ok: v });
    expect([r.statusCode, r.body.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
    expect(settings().pointAdjustments).toEqual([ADJ]);
    expect(writes()).toEqual([]);
  });
});

describe('a questioned result decided "replay" (void, then the fresh copy)', () => {
  const Q = () => db.t('tournament_changes').find((c) => c.id === 'q1')!;
  const ask = () => {
    seed('void');
    db.t('tournament_changes').push({ id: 'q1', tournament_id: T, match_id: M, kind: 'result_question', actor_id: p(2), reason: 'Flag fell first', before: {}, created_at: new Date().toISOString(), closed_at: null });
  };
  const decide = async (body: Record<string, unknown> = {}) => {
    const r = res();
    await decideQuestion({ userId: ORG, params: { id: M }, body: { decision: 'replay', ...body } } as any, r);
    return r;
  };

  test('without later_rounds_ok → 409 LATER_ROUNDS_PAIRED; not voided, no copy, the question stays open', async () => {
    ask();
    const n = db.t('matches').length;
    const r = await decide();
    expect([r.statusCode, r.body.code, r.body.at]).toEqual([409, 'LATER_ROUNDS_PAIRED', 'void']);
    expect(r.body.impact.later_rounds).toEqual([2]);
    expect(tm().voided_at).toBeNull();
    expect(db.t('matches')).toHaveLength(n);
    expect(Q().closed_at).toBeNull();
    expect(writes()).toEqual([]);
  });

  test('with later_rounds_ok: true → voided, the copy made, the question closed', async () => {
    ask();
    const n = db.t('matches').length;
    const r = await decide({ later_rounds_ok: true });
    expect([r.statusCode, r.body.code]).toEqual([200, undefined]);
    expect(tm().voided_at).toEqual(expect.any(String));
    expect(db.t('matches')).toHaveLength(n + 1);
    expect(r.body.replay_id).toBe(tm().replaced_by);
    expect(db.t('matches').find((m) => m.id === r.body.replay_id)).toMatchObject({ status: 'scheduled', round: 1 });
    expect(Q().outcome).toBe('replay');
  });
});

describe('adjustmentImpact (pure)', () => {
  const g = (round: number | null, no: number, a: string, b: string | null, over: Partial<ImpactMatch> = {}): ImpactMatch =>
    ({ id: `${round}-${no}`, round, match_no: no, bracket: null, status: 'scheduled', team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b, ...over });
  const run = (ms: ImpactMatch[], swiss: Record<string, unknown> = {}, format = 'swiss') =>
    adjustmentImpact('Anand', 'Anand', { format, settings: { v: 1, swiss }, entry_kind: 'singles' }, 'chess', ms, (id) => id);
  const r1 = [g(1, 0, 'Anand', 'Carlsen', { status: 'completed' }), g(1, 1, 'Gukesh', 'Humpy')];

  test('rounds 2 and 3 paired → named, with that team\'s games only, in round order', () => {
    const x = run([...r1, g(3, 0, 'Humpy', 'Anand'), g(2, 1, 'Anand', 'Gukesh', { status: 'live' }), g(2, 0, 'Carlsen', 'Humpy')])!;
    expect(x.later_rounds).toEqual([2, 3]);
    expect(x.lines).toEqual([
      'Rounds 2 and 3 are already paired, using the table without this change. Those pairings stay as they are — they are not paired again.',
      'What changes: Anand’s points and place in the table.',
      'Games affected: Round 2 · Board 2 · Anand v Gukesh (in play); Round 3 · Board 1 · Humpy v Anand (not started).',
    ]);
  });

  test('only round 1 paired → null', () => expect(run(r1, { paired: 1 })).toBeNull());
  test('a round-1 draft waiting → null (round 1 is not paired on the table)', () => {
    expect(run([], { draft: { round: 1, pairs: [{ white: 'Anand', black: 'Carlsen' }], bye: null } })).toBeNull();
  });

  test('a round-2 draft waiting → named, with the board', () => {
    const x = run(r1, { paired: 1, draft: { round: 2, pairs: [{ white: 'Gukesh', black: 'Anand' }], bye: null } })!;
    expect([x.later_rounds, x.draft_round, x.knockout]).toEqual([[], 2, false]);
    expect(x.lines[0]).toContain('Round 2 is waiting on the Pairings desk, paired without this change.');
    expect(x.lines.join(' ')).toContain('Round 2 · Board 1 · Gukesh v Anand (waiting to publish)');
  });

  test('the draft\'s bye is this team\'s → said', () => {
    const x = run(r1, { paired: 1, draft: { round: 2, pairs: [{ white: 'Gukesh', black: 'Carlsen' }], bye: 'Anand' } })!;
    expect(x.games).toEqual([{ round: 2, board: null, a: 'Anand', b: null, status: 'waiting to publish', stage: 'draft' }]);
    expect(x.lines.join(' ')).toContain('Round 2 · Anand · bye (waiting to publish)');
  });

  test('knockout drawn → named', () => {
    const x = run([...r1, g(1, 0, 'Anand', 'Gukesh', { id: 'ko1', bracket: 'ko' })]);
    expect(x).not.toBeNull(); // a knockout alone is enough to ask
    expect([x!.later_rounds, x!.knockout]).toEqual([[], true]);
    expect(x!.lines).toContain('The knockout was drawn from the table without this change. It stays as it is.');
    expect(x!.lines.join(' ')).toContain('Knockout · Anand v Gukesh');
  });

  test('a later round without this team → still named, and says none of their games', () => {
    const x = run([...r1, g(2, 0, 'Carlsen', 'Gukesh')])!;
    expect(x.later_rounds).toEqual([2]);
    expect(x.lines[x.lines.length - 1]).toBe('Games affected: none of Anand’s games so far.');
  });

  test('not a Swiss → null', () => expect(run([...r1, g(2, 0, 'Anand', 'Gukesh')], {}, 'league')).toBeNull());
});

// The key of the warning shown (decision 1): "… anyway" sends back the key it was asked with; a round paired while the
// organiser was reading is asked again, never saved over unseen.
describe('the warning seen is the one that stands now (later_rounds_key)', () => {
  test.each(PATHS)('%s: the 409 carries the key; sent back unchanged → done', async (path) => {
    seed(path);
    const first = await act(path);
    expect(first.body.key).toEqual(expect.any(String));
    const n = db.t('matches').length;
    const q: Record<string, string> = path === 'points_unadjust' ? { later_rounds_ok: '1', later_rounds_key: String(first.body.key) } : {};
    const r = await act(path, path === 'points_unadjust' ? {} : { later_rounds_ok: true, later_rounds_key: first.body.key }, q);
    expect([r.statusCode, r.body.code]).toEqual([200, undefined]);
    expectDone(path, n);
  });
  test.each(PATHS)('%s: a key from before a round was paired → asked again, nothing done', async (path) => {
    seed(path);
    const first = await act(path);
    const n = db.t('matches').length;
    db.t('matches').push(game('r3-new', 3, 0, 1, 3)); // round 3 paired while the question was on screen
    const q: Record<string, string> = path === 'points_unadjust' ? { later_rounds_ok: '1', later_rounds_key: String(first.body.key) } : {};
    const r = await act(path, path === 'points_unadjust' ? {} : { later_rounds_ok: true, later_rounds_key: first.body.key }, q);
    expect([r.statusCode, r.body.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
    expect(r.body.key).not.toBe(first.body.key);
    expect(r.body.impact.later_rounds).toEqual([2, 3]);
    expectNotDone(path, n + 1); // + the round-3 game pushed above
  });
});

test('points: a failed tournament read is a 503, never "not found" (nothing written)', async () => {
  seed('points_adjust');
  failRead = (t, op, cols) => t === 'tournaments' && op === 'select' && cols === 'id, name, format, status';
  const r = await act('points_adjust', { later_rounds_ok: true });
  expect(r.statusCode).toBe(503);
  expect(settings().pointAdjustments ?? []).toEqual([]);
  expect(writes()).toEqual([]);
});
