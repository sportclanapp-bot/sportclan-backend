/**
 * Board group follow-up (Dipak, 12 Dec 2026) · SERVER GAP 3 of the app early log: GET /tournaments/:id/swiss (the
 * Pairings desk) says whether the Swiss is finished — every round paired and every game in them played (completed,
 * or abandoned: decided without play) — with the games still to play, so the app can hold the TRF button until the
 * export can work. The TRF export's NOT_FINISHED refusal uses the same rule.
 */
import * as fs from 'fs';
import * as path from 'path';
import { swissProgress } from '../utils/swissFinished';

const g = (status: string, b: string | null = 'B') => ({ team_a_id: 'A', team_b_id: b, status });
let ctxNow: any = null;
jest.mock('../utils/supabase', () => ({ supabase: {} }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false), isPairingsArbiter: jest.fn(async () => false) }));
jest.mock('../controllers/tournaments.controller', () => ({ ...jest.requireActual('../controllers/tournaments.controller'), swissContext: jest.fn(async () => ctxNow) }));
// eslint-disable-next-line import/first
import { getSwiss } from '../controllers/swiss.controller';

const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };

describe('the rule', () => {
  test('finished: every round paired and every game completed or abandoned', () => {
    expect(swissProgress({ rounds: 2, paired: 2 }, [g('completed'), g('abandoned')])).toEqual({ finished: true, games_left: 0 });
  });
  test('a round still to pair → not finished, even with nothing left to play', () => {
    expect(swissProgress({ rounds: 3, paired: 2 }, [g('completed')])).toEqual({ finished: false, games_left: 0 });
    expect(swissProgress({ rounds: 3 }, [])).toEqual({ finished: false, games_left: 0 });
  });
  test('a game scheduled or live → not finished; counted', () => {
    expect(swissProgress({ rounds: 2, paired: 2 }, [g('completed'), g('scheduled'), g('live')])).toEqual({ finished: false, games_left: 2 });
  });
  test('a bye (no second side) is not a game to play', () => {
    expect(swissProgress({ rounds: 1, paired: 1 }, [g('completed'), g('scheduled', null)])).toEqual({ finished: true, games_left: 0 });
  });
});

describe('GET /swiss carries it', () => {
  const ctx = (paired: number, ms: unknown[]) => ({ sw: { rounds: 2, paired }, ms, colours: true });
  test('finished / games_left on the desk’s reply', async () => {
    ctxNow = ctx(2, [g('completed'), g('scheduled')]);
    let r = res();
    await getSwiss({ userId: 'U', params: { id: 'T' } } as never, r);
    expect([r.body.finished, r.body.games_left]).toEqual([false, 1]);
    ctxNow = ctx(2, [g('completed'), g('completed')]);
    r = res();
    await getSwiss({ userId: 'U', params: { id: 'T' } } as never, r);
    expect([r.body.finished, r.body.games_left, r.body.rounds, r.body.paired]).toEqual([true, 0, 2, 2]);
  });
  test('the TRF export refuses by the same rule', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'boardExports.controller.ts'), 'utf8');
    expect(src).toContain('if (!swissProgress(ctx.sw, ctx.ms).finished) return res.status(409)');
  });
});
