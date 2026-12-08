/**
 * Audit #14 (11 Oct 2026): a typed score only checked "may officiate", so a
 * second phone could write a whole result while someone else held the scoring
 * pad (and on a deactivated sport). It now uses the live scorer's gate.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
let leaseOk = true;
let inactive = false;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({
  ...jest.requireActual('../utils/scoringLease'),
  checkLease: jest.fn(async () => (leaseOk ? { ok: true } : { ok: false, reason: 'held', lease: { holder_id: 'other', device_id: 'phone-2' } })),
}));
jest.mock('../utils/sportCache', () => ({
  ...jest.requireActual('../utils/sportCache'),
  getSport: jest.fn(async () => ({ slug: 'football', allows_draw: true })),
}));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => inactive) }));

// eslint-disable-next-line import/first
import { typedScore, authorizeScorer } from '../controllers/scoring.controller';

const M = 'mmmmmmmm-mmmm-4mmm-8mmm-000000000014';
const call = async () => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await typedScore({ userId: 'me', params: { id: M }, body: { A: 2, B: 1 }, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};

describe('audit #14: a typed score respects the scoring pad', () => {
  beforeEach(() => {
    leaseOk = true; inactive = false;
    db = fakeDb({ matches: [{ id: M, sport_id: 's-fb', status: 'live', voided_at: null, rules: {}, format: null, overs: null, created_by: 'me', umpire_id: null, scorer_id: null, tournament_id: null, team_a_id: null, team_b_id: null }], match_events: [] });
  });
  it('refused (409) while another phone holds the pad, and nothing is written', async () => {
    leaseOk = false;
    const r = await call();
    expect(r.statusCode).toBe(409);
    expect(db.t('match_events')).toHaveLength(0);
  });
  it('refused on a deactivated sport', async () => {
    inactive = true;
    const r = await call();
    expect(r.body.code).toBe('SPORT_INACTIVE');
  });
});

// Voided-live (b) · VL-P29 / P25.
describe('a voided match takes no typed result, and is not reopened for a correction', () => {
  beforeEach(() => { leaseOk = true; inactive = false; });
  it('VL-P29: a match voided while live refuses a typed score; nothing is written', async () => {
    db.t('matches')[0]!.voided_at = '2026-12-08T06:00:00Z';
    const r = await call();
    expect([r.statusCode, r.body.code]).toEqual([409, 'MATCH_FINISHED']);
    expect(db.t('match_events')).toHaveLength(0);
    expect(db.t('matches')[0]!.status).toBe('live');
  });
  it('VL-P25: a voided finished result with a correction open stays finished for its organiser', async () => {
    Object.assign(db.t('matches')[0]!, { status: 'completed', tournament_id: 'T', voided_at: '2026-12-08T06:00:00Z' });
    db.t('tournaments').push({ id: 'T', created_by: 'me', parent_id: null });
    db.t('tournament_changes').push({ id: 'c1', kind: 'result_correction', match_id: M, tournament_id: 'T', closed_at: null });
    const a = await authorizeScorer(M, 'me', null);
    expect(a.ok && a.match.status).toBe('completed');
  });
});
