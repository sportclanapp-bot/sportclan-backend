/**
 * CH-020 (b) (Dipak, 16 Dec 2026) · correcting a Swiss round's result after a later round is paired: before it is
 * saved the organiser is shown what changes (points, the table, the tie-breaks; the later pairings stand, made with the
 * old result) and which games are affected (each later game of the two players, a waiting draft's boards, the
 * knockout's). The server refuses the correction until that has been seen (`later_rounds_ok`), on "Correct the
 * result" and on a question's "Correct it". Nothing later paired, a round robin, the knockout itself: no warning.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG) }));
jest.mock('../middleware/admin.middleware', () => ({ ...jest.requireActual('../middleware/admin.middleware'), isAdminUser: jest.fn(async () => false) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async (id: string) => (id === 'cr' ? 'carrom' : 'chess')) }));
// eslint-disable-next-line import/first
import type { ImpactMatch, correctionImpact as CorrectionImpactFn } from '../utils/swissCorrectionImpact';
// (required inside the tests, so the code before CH-020 fails those tests alone, not the file)
const correctionImpact: typeof CorrectionImpactFn = (...a) => (require('../utils/swissCorrectionImpact') as { correctionImpact: typeof CorrectionImpactFn }).correctionImpact(...a);
// eslint-disable-next-line import/first
import { startCorrection, getCorrection, getCorrectionImpact } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { decideQuestion } from '../controllers/questions.controller';

const ORG = '44444444-4444-4444-8444-444444444444';
const T = '33333333-3333-4333-8333-333333333333';
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const now = new Date().toISOString();
const g = (id: string, round: number, no: number, a: string, b: string | null, status = 'scheduled', extra: Record<string, unknown> = {}): ImpactMatch & Record<string, unknown> => ({
  id, tournament_id: T, round, match_no: no, bracket: null, status, team_a_id: a, team_b_id: b, team_a_name: a.toUpperCase(), team_b_name: b ? b.toUpperCase() : 'BYE',
  score_summary: b ? {} : { bye: true }, winner_team_id: status === 'completed' ? a : null, voided_at: null, completed_at: now, sport_id: 's', created_by: ORG, ...extra,
});
// Round 1: anand beat carlsen (board 1), gukesh beat ding (board 2). Round 2 paired: anand v gukesh, ding v carlsen.
const r1 = g('m1', 1, 0, 'anand', 'carlsen', 'completed');
const later = [g('m2', 1, 1, 'gukesh', 'ding', 'completed'), g('m3', 2, 0, 'anand', 'gukesh', 'live'), g('m4', 2, 1, 'ding', 'carlsen')];
const swissT = (settings: Record<string, unknown> = {}) => ({ format: 'swiss', settings: { v: 1, swiss: { rounds: 4, paired: 2, ...settings } }, tiebreaker_rules: ['buchholz_cut1', 'buchholz', 'sonneborn_berger'] });

describe('the impact (pure)', () => {
  test('round 1 corrected after round 2 is paired: the rounds, what changes, each later game of the two players', () => {
    const x = correctionImpact(r1, swissT(), 'chess', [r1, ...later], (id) => id)!;
    expect(x.later_rounds).toEqual([2]);
    expect(x.games).toEqual([
      { round: 2, board: 1, a: 'ANAND', b: 'GUKESH', status: 'in play', stage: 'swiss' },
      { round: 2, board: 2, a: 'DING', b: 'CARLSEN', status: 'not started', stage: 'swiss' },
    ]);
    expect(x.lines[0]).toBe('Round 2 is already paired, using this game’s old result. Those pairings stay as they are — they are not paired again.');
    expect(x.lines[1]).toMatch(/^What changes: ANAND’s and CARLSEN’s points and places in the table, and the tie-breaks \(.*Buchholz.*Sonneborn-Berger\) of everyone who has played them\.$/);
    expect(x.lines[2]).toBe('Games affected: Round 2 · Board 1 · ANAND v GUKESH (in play); Round 2 · Board 2 · DING v CARLSEN (not started).');
  });
  test('a round waiting on the desk is named, with the players\' drafted boards; byes too', () => {
    const draft = { round: 3, pairs: [{ white: 'ding', black: 'gukesh' }, { white: 'carlsen', black: 'anand' }], bye: null };
    const x = correctionImpact(r1, swissT({ draft }), 'chess', [r1, ...later, g('m5', 2, 900, 'anand', null, 'completed')], (id) => id.toUpperCase())!;
    expect(x.draft_round).toBe(3);
    expect(x.lines.some((l) => l.startsWith('Round 3 is waiting on the Pairings desk, paired with the old result.'))).toBe(true);
    expect(x.games.filter((y) => y.stage === 'draft')).toEqual([{ round: 3, board: 2, a: 'CARLSEN', b: 'ANAND', status: 'waiting to publish', stage: 'draft' }]);
    expect(x.lines[x.lines.length - 1]).toContain('Round 2 · ANAND · bye');
  });
  test('carrom: the same warning, its own tie-break words', () => {
    const x = correctionImpact(r1, { ...swissT(), tiebreaker_rules: ['points_diff'] }, 'carrom', [r1, ...later], (id) => id)!;
    expect(x.lines.join(' ')).toContain('the tie-breaks (Net score (points difference))');
  });
  test('no warning: nothing later paired; a round robin; the knockout game itself; a draft of the same round', () => {
    expect(correctionImpact(later[1]!, swissT(), 'chess', [r1, ...later], (id) => id)).toBeNull(); // the latest round
    expect(correctionImpact(r1, { ...swissT(), format: 'round_robin' }, 'chess', [r1, ...later], (id) => id)).toBeNull();
    expect(correctionImpact({ ...r1, bracket: 'ko' }, swissT(), 'chess', [r1, ...later], (id) => id)).toBeNull();
    expect(correctionImpact(later[1]!, swissT({ draft: { round: 2, pairs: [], bye: null } }), 'chess', [r1, ...later], (id) => id)).toBeNull();
  });
  test('the knockout drawn from the table counts as later', () => {
    const ko = { ...g('k1', 1, 0, 'anand', 'ding'), bracket: 'ko' };
    const x = correctionImpact(later[1]!, swissT(), 'chess', [r1, ...later, ko], (id) => id);
    expect(x).not.toBeNull(); // (board audit §5: an assertion first, not a TypeError on a missing impact)
    expect(x!.knockout).toBe(true);
    expect(x!.games).toEqual([{ round: null, board: null, a: 'ANAND', b: 'DING', status: 'knockout', stage: 'knockout' }]);
  });
});

const seed = (format = 'swiss', sport = 's') => {
  db = fakeDb({
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: sport, created_by: ORG, ...swissT(), format }],
    matches: [r1, ...later].map((m) => ({ ...m })), tournament_changes: [], match_events: [], rating_history: [], users: [{ id: ORG, name: 'Org' }],
  });
};
const corrections = () => db.t('tournament_changes').filter((c) => c.kind === 'result_correction');

describe('the server refuses until the warning is seen', () => {
  test('Correct the result without later_rounds_ok → 409 LATER_ROUNDS_PAIRED with the impact; nothing saved', async () => {
    seed();
    const r = res();
    await startCorrection({ userId: ORG, params: { id: 'm1' }, body: { reason: 'Sheet says draw' } } as any, r);
    expect([r.statusCode, r.body.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
    expect(r.body.impact.games).toHaveLength(2);
    expect(r.body.error).toContain('Round 2 is already paired');
    expect(corrections()).toHaveLength(0);
  });
  test('with later_rounds_ok → the correction opens, the warning is kept with it and shown on its banner', async () => {
    seed();
    const r = res();
    await startCorrection({ userId: ORG, params: { id: 'm1' }, body: { reason: 'Sheet says draw', later_rounds_ok: true } } as any, r);
    expect(r.statusCode).toBe(200);
    expect(corrections()).toHaveLength(1);
    expect(corrections()[0]!.before.later[0]).toContain('Round 2 is already paired');
    const b = res();
    await getCorrection({ userId: ORG, params: { id: 'm1' } } as any, b);
    expect(b.body.correction.later[0]).toContain('Round 2 is already paired');
  });
  test('control: the latest round corrects with no warning (nothing later); a round robin too', async () => {
    seed();
    const r = res();
    await startCorrection({ userId: ORG, params: { id: 'm4' }, body: { reason: 'Wrong winner' } } as any, r);
    expect(r.statusCode).toBe(409); // m4 isn't finished: the usual rule, not the warning
    expect(r.body.code).toBe('NOT_FINISHED');
    seed('round_robin');
    const rr = res();
    await startCorrection({ userId: ORG, params: { id: 'm1' }, body: { reason: 'Sheet says draw' } } as any, rr);
    expect(rr.statusCode).toBe(200);
  });
  test('GET …/correction/impact: the organiser reads it before saving; anyone else is refused', async () => {
    seed();
    const r = res();
    await getCorrectionImpact({ userId: ORG, params: { id: 'm1' } } as any, r);
    expect(r.body.impact.later_rounds).toEqual([2]);
    const o = res();
    await getCorrectionImpact({ userId: 'someone', params: { id: 'm1' } } as any, o);
    expect(o.statusCode).toBe(403);
  });
  test('a question answered "Correct it" passes the seen warning on (and is refused without it)', async () => {
    seed();
    db.t('tournament_changes').push({ id: 'q1', tournament_id: T, match_id: 'm1', kind: 'result_question', reason: 'I did not resign', closed_at: null, before: { team_id: 'carlsen' }, public: true, created_at: now });
    const no = res();
    await decideQuestion({ userId: ORG, params: { id: 'm1' }, body: { decision: 'correct' } } as any, no);
    expect([no.statusCode, no.body.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
    expect(corrections()).toHaveLength(0);
    const yes = res();
    await decideQuestion({ userId: ORG, params: { id: 'm1' }, body: { decision: 'correct', later_rounds_ok: true } } as any, yes);
    expect(yes.statusCode).toBe(200);
    expect(corrections()).toHaveLength(1);
  });
});
