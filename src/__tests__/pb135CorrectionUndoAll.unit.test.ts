/**
 * PB-135 (pickleball R1-2 phone fix pass, 6 Dec 2026): a finished tournament match with a correction open — the
 * organiser undid EVERY point on the pad (34 undos, 0 events left), then the first corrected point was refused
 * 409 MATCH_DECIDED, so the corrected result couldn't be played. authorizeScorer rebuilds the score for the checks
 * from the balls (audit D3 v2), but with no balls left the rebuild returned the stored, finished score. With one ball
 * left it worked. The check is shared: every best-of sport (pickleball, badminton, table tennis, tennis, volleyball)
 * and a first-to basketball game (TARGET_REACHED) were refused the same way.
 * Fixed: while correcting a match that was scored on the pad (the correction's snapshot holds balls), an empty log is
 * a 0–0 match; a typed result (no balls in the snapshot) keeps its stored score; a failed read keeps it too.
 */
let mockMatch: Record<string, any> = {};
let mockEvents: Array<Record<string, any>> = [];
let mockSnapshotFirst: unknown = { id: 'e1' }; // the correction snapshot's first ball (null = a typed result)
let mockSnapshotError: unknown = null;
const mockTables: string[] = [];
jest.mock('../utils/supabase', () => {
  const chain = (t: string): any => {
    const c: any = {};
    for (const m of ['select', 'eq', 'in', 'is', 'limit', 'order', 'range', 'update', 'not', 'neq']) c[m] = jest.fn(() => c);
    const one = async () => {
      mockTables.push(t);
      if (t === 'matches') return { data: mockMatch, error: null };
      if (t === 'tournament_changes') return mockSnapshotError ? { data: null, error: mockSnapshotError } : { data: { first: mockSnapshotFirst }, error: null };
      return { data: null, error: null };
    };
    c.maybeSingle = jest.fn(one);
    c.single = jest.fn(one);
    c.then = (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: [], error: null, count: 0 }));
    return c;
  };
  return { supabase: { from: jest.fn((t: string) => chain(t)), rpc: jest.fn(async () => ({ data: null, error: null })) } };
});
jest.mock('../utils/matchEventsAll', () => ({ matchEventsAll: jest.fn(async () => mockEvents) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockMatch.__slug })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true) }));
jest.mock('../utils/hubReadOnly', () => ({ hubRefusal: jest.fn(async () => null) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/correctionMask', () => ({
  ...jest.requireActual('../utils/correctionMask'),
  correctionEditor: jest.fn(async () => true), // the organiser, correction open
  isBeingCorrected: jest.fn(async () => true),
}));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(), matchFollowerIds: jest.fn() }));

// eslint-disable-next-line import/first
import { authorizeScorer, validateScoringEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { standardRules } from '../utils/matchRules';

const MID = '11111111-1111-4111-8111-111111111111';
const ME = '22222222-2222-4222-8222-222222222222';
const finished = (slug: string, rules: object, ss: object) => ({
  __slug: slug, id: MID, created_by: ME, status: 'completed', sport_id: 's', tournament_id: 't', voided_at: null,
  team_a_id: 'ta', team_b_id: 'tb', team_a_name: 'A', team_b_name: 'B', format: null, overs: null, rules, round: 1,
  group_label: null, created_at: '2026-12-06T10:00:00Z', is_ranked: false, score_summary: ss,
});
const point = { event_type: 'score', payload: { team_side: 'A', kind: 'point' } };
const pickleballWon = { A: { sets: [11, 11], score: 2, points: 0 }, B: { sets: [7, 5], score: 0, points: 0 }, winner_side: 'A', result: 'A won' };

async function firstCorrectedPoint(ev: { event_type: string; payload: Record<string, unknown> } = point) {
  const a = await authorizeScorer(MID, ME, 'dev-1');
  expect(a.ok).toBe(true);
  const m = (a as { match: Record<string, any> }).match;
  return { summary: m.score_summary, refusal: await validateScoringEvent(MID, m as never, ev as never, undefined, { clientKey: 'k-new' }) };
}

beforeEach(() => { mockEvents = []; mockSnapshotFirst = { id: 'e1' }; mockSnapshotError = null; mockTables.length = 0; });

test('PB-135: pickleball 11–7, 11–5 corrected, every point undone → the first corrected point is taken (0–0)', async () => {
  mockMatch = finished('pickleball', standardRules('pickleball'), pickleballWon);
  const { summary, refusal } = await firstCorrectedPoint();
  expect(refusal).toBeNull();
  expect([summary.A.score, summary.B.score]).toEqual([0, 0]);
  expect(mockTables).toContain('tournament_changes'); // asked only because the log is empty
});

test('every other best-of sport the same (badminton, table tennis, tennis, volleyball)', async () => {
  for (const [sport, need] of [['badminton', 2], ['tabletennis', 3], ['tennis', 2], ['volleyball', 3]] as const) {
    mockMatch = finished(sport, standardRules(sport), { A: { score: need }, B: { score: 0 }, winner_side: 'A' });
    const { refusal } = await firstCorrectedPoint();
    expect([sport, refusal]).toEqual([sport, null]);
  }
});

test('a first-to basketball game (3x3 to 21) the same — not "a side has reached 21"', async () => {
  mockMatch = finished('basketball', { ...standardRules('basketball'), targetScore: 21 }, { A: { score: 21, points: 21 }, B: { score: 15, points: 15 } });
  const { refusal } = await firstCorrectedPoint({ event_type: 'score', payload: { team_side: 'A', kind: '2pt', value: 2 } });
  expect(refusal).toBeNull();
});

test('a typed result (no balls in the correction snapshot) keeps its stored score — refused as before', async () => {
  mockSnapshotFirst = null;
  mockMatch = finished('pickleball', standardRules('pickleball'), pickleballWon);
  const { summary, refusal } = await firstCorrectedPoint();
  expect(refusal?.body.code).toBe('MATCH_DECIDED');
  expect(summary.A.score).toBe(2);
});

test('the snapshot read failing keeps the stored score (refused, nothing stored wrongly)', async () => {
  mockSnapshotError = { message: 'fetch failed' };
  mockMatch = finished('pickleball', standardRules('pickleball'), pickleballWon);
  expect((await firstCorrectedPoint()).refusal?.body.code).toBe('MATCH_DECIDED');
});

test('with a ball left the score is rebuilt from it (unchanged) and the snapshot is not read', async () => {
  mockMatch = finished('pickleball', { ...standardRules('pickleball'), scoring: 'rally' }, pickleballWon);
  mockEvents = [{ event_type: 'score', payload: { team_side: 'B', kind: 'point' }, clock_seconds: null, period: 1 }];
  const { summary, refusal } = await firstCorrectedPoint();
  expect(refusal).toBeNull();
  expect([summary.A.score, summary.B.score, summary.B.points]).toEqual([0, 0, 1]);
  expect(mockTables).not.toContain('tournament_changes');
});
