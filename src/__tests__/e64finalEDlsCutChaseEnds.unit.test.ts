/**
 * E64 final e (audit #2 S7b / GAPS 5): D-31's server wiring — a chase a DLS target cut ENDS AT ITS CUT through the
 * real code paths, not at the match's full overs:
 *   site 1 · matches.controller staleMatchOutcome (the stale-match sweep / Abandon's "already decided" check)
 *   site 2 · matches.controller completeMatch (End match: a cut chase played out is over — no MATCH_NOT_OVER)
 * Both pass chaseBalls(overs, summary) into cricketStage; with `chaseBalls: null` there the server judged the chase on
 * the full overs again and every unit test stayed green.
 *
 * The match: 5 overs a side. A batted first, 30 off 30 balls. Rain: the chase was cut to 3 overs, DLS target 20.
 * B made 18 off 18 balls (the 3 overs): the chase is over and A won by the DLS target.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ME = 'me'; const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000f00e1';
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket', is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/knockout', () => ({ ...jest.requireActual('../utils/knockout'), isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { completeMatch, staleMatchOutcome } from '../controllers/matches.controller';

const OVERS = 5;
const summary = (chaseBallsPlayed: number, chaseRuns: number, dls: Record<string, unknown> = { dls_applied: true, dls_target: 20, dls_overs: 3 }) => ({
  toss_winner_side: 'A', first_batting_side: 'A',
  A: { runs: 30, wickets: 0, balls: 30 }, B: { runs: chaseRuns, wickets: 0, balls: chaseBallsPlayed }, ...dls,
});
const match = { rules: { style: 'limited', overs: OVERS }, format: 'T20', overs: OVERS, toss_choice: 'bat' };

describe('site 1 · staleMatchOutcome (matches.controller, cricketStage with chaseBalls)', () => {
  test('a chase cut to 3 overs, played out (18 balls) short of the DLS target: decided — A won', () => {
    expect(staleMatchOutcome('cricket', summary(18, 18), match, [])).toEqual({ side: 'A' });
  });
  test('the same chase one ball short of the cut: not decided yet', () => {
    expect(staleMatchOutcome('cricket', summary(17, 17), match, [])).toBeNull();
  });
  test('no target applied: the chase lasts the match\'s 5 overs (18 balls is not the end)', () => {
    expect(staleMatchOutcome('cricket', summary(18, 18, {}), match, [])).toBeNull();
  });
});

describe('site 2 · completeMatch (End match on a cut chase)', () => {
  let seq = 0;
  const ball = (side: 'A' | 'B') => ({ id: `e${++seq}`, match_id: M, event_type: 'ball', payload: { team_side: side, runs: 1 }, created_at: new Date(Date.UTC(2026, 11, 1, 10, 0, 0) + seq * 1000).toISOString() });
  const row = (ss: Record<string, unknown>) => ({ id: M, sport_id: 's-cr', status: 'live', created_by: ME, umpire_id: null, scorer_id: null, tournament_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Lions', team_b_name: 'Tigers', is_ranked: false, round: null, group_label: null, next_match_id: null, score_summary: ss, toss_choice: 'bat', format: 'T20', overs: OVERS, rules: { style: 'limited', overs: OVERS }, voided_at: null, winner_team_id: null, scheduled_at: '2026-12-01T09:00:00Z' });
  const seed = (chaseBalls: number, dls: Record<string, unknown> = { dls_applied: true, dls_target: 20, dls_overs: 3 }) => {
    seq = 0;
    const evs = [...Array.from({ length: 30 }, () => ball('A')), ...Array.from({ length: chaseBalls }, () => ball('B'))];
    db = fakeDb({ matches: [row(summary(chaseBalls, chaseBalls, dls))], match_events: evs, match_participants: [] });
    // finalize_match isn't in the fake: its "not applied yet" answer takes the sequential path, which writes the row.
    const rpc = db.client.rpc;
    (db.client as { rpc: unknown }).rpc = async (fn: string, args: Record<string, unknown>) => (fn === 'finalize_match' ? { data: null, error: { code: 'PGRST202', message: 'not found' } } : rpc(fn, args));
  };
  const call = async (body: object) => {
    const r: any = { statusCode: 200, body: null };
    r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
    r.json = jest.fn((b: unknown) => { r.body = b; return r; });
    r.setHeader = jest.fn();
    await completeMatch({ userId: ME, params: { id: M }, body, query: {}, headers: {}, get: () => undefined, header: () => undefined } as any, r);
    return r;
  };

  test('the chase cut to 3 overs is over after 18 balls: End match takes A\'s win (no "The chase isn\'t over")', async () => {
    seed(18);
    const r = await call({ winner_side: 'A' });
    expect(r.body?.code).not.toBe('MATCH_NOT_OVER');
    expect(r.statusCode).toBe(200);
    expect(db.t('matches')[0]!.status).toBe('completed');
    expect(String((db.t('matches')[0]!.score_summary as { result?: unknown }).result)).toMatch(/^Lions won/);
  });
  test('one ball short of the cut: still a chase — refused MATCH_NOT_OVER', async () => {
    seed(17);
    const r = await call({ winner_side: 'A' });
    expect([r.statusCode, r.body?.code]).toEqual([400, 'MATCH_NOT_OVER']);
    expect(db.t('matches')[0]!.status).toBe('live');
  });
});
