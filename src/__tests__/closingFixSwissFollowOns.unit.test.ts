/**
 * Closing check (18 Dec 2026) · the Swiss follow-ons:
 *  CC-S1c · the knockout's own re-check: a game reopened between the result's read and the knockout's own read (a
 *           correction being saved) → no knockout drawn from the old table; the next result draws it.
 *  B1 class · Publish's put-back after its games weren't written is checked: "still waiting here" only when it landed,
 *           else said plainly (round 1: make the draw again; a later round: back to the desk with the hourly sweep), and
 *           the sweep never pairs on from a round 1 that has no games.
 *  B1 class · a swap in a published round is all or nothing: a game's write that fails puts the boards swapped so far
 *           back (503 SWAP_NOT_SAVED), never a player on two boards.
 * Harness from boardAudit2SwissNarrowsAndFence (jsonPaths on: the narrows as written).
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
let db = fakeDb();
let hook: ((t: string, op: Op, q: { cols: string | null; set?: any }) => { message: string } | null | void) | null = null;
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => fakeDb(seed, { jsonPaths: true, fail: (t, op, q) => hook?.(t, op, q) ?? null });
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), isPairingsArbiter: jest.fn(async () => false), tournamentOrganiserIds: jest.fn(async () => []), swissDeskPeople: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess' })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'chess') }));
jest.mock('../utils/entryLineups', () => ({ fillEntryLineups: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { publishSwissRound, swapSwissPairing } from '../controllers/swiss.controller';
// eslint-disable-next-line import/first
import { swissAfterResult, sweepStalledDraws } from '../controllers/tournaments.controller';

const T = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const p = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const entry = (i: number) => ({ id: `e${i}`, tournament_id: T, team_id: p(i), status: 'approved', seed: i, entered_at: `2026-12-0${i}T00:00:00Z`, club: null, team: { id: p(i), name: `Player ${i}` } });
const draft1 = { round: 1, pairs: [{ white: p(1), black: p(4) }, { white: p(5), black: p(2) }, { white: p(3), black: p(6) }], bye: null };
const game = (i: number, a: number, b: number, round: number, over: Record<string, unknown> = {}) => ({ id: `r${round}m${i}`, tournament_id: T, team_a_id: p(a), team_b_id: p(b), team_a_name: `Player ${a}`, team_b_name: `Player ${b}`,
  winner_team_id: p(a), status: 'completed', score_summary: {}, scheduled_at: '2026-12-20T04:30:00Z', round, match_no: i, bracket: null, voided_at: null, ...over });
const round1 = () => [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => game(i, a!, b!, 1));
const seed = (sw: Record<string, unknown>, matches: Array<Record<string, unknown>> = []) => {
  hook = null;
  db = mkDb({
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: 's', format: 'swiss', created_by: ORG, status: 'live', fixtures_generated: true, entry_kind: 'singles', parent_id: null, is_parent: false,
      start_date: '2026-12-20', end_date: '2026-12-21', daily_start_time: '10:00', daily_end_time: '20:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 3, ground_names: ['Board 1', 'Board 2', 'Board 3'],
      venue: 'Hall', city_id: null, match_rules: { default: { baseMinutes: 15, incrementSeconds: 10, drawAllowed: true } }, tiebreaker_rules: ['buchholz'],
      settings: { v: 1, rev: 'r0', swiss: { rounds: 5, check: true, paired: 0, tpn: [1, 2, 3, 4, 5, 6].map(p), ...sw } }, updated_at: '2026-12-16T00:00:00Z' }],
    tournament_entries: [1, 2, 3, 4, 5, 6].map(entry), matches, sports: [{ id: 's', slug: 'chess' }], swiss_bye_requests: [],
    teams: [1, 2, 3, 4, 5, 6].map((i) => ({ id: p(i), name: `Player ${i}` })), team_members: [], tournament_organisers: [], match_participants: [],
  });
};
const sw = () => db.t('tournaments')[0]!.settings.swiss;
const ko = () => db.t('matches').filter((m) => m.bracket === 'ko');
const publish = async (body: Record<string, unknown> = {}) => { const r = res(); await publishSwissRound({ userId: ORG, params: { id: T }, body } as any, r); return r; };
const CTX_GAMES = 'id, team_a_id, team_b_id, winner_team_id, status, score_summary, scheduled_at, overs, round, match_no';
beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

describe('CC-S1c · the knockout re-checks the round itself', () => {
  test('control: the last round over → the top-3 knockout drawn', async () => {
    seed({ rounds: 1, paired: 1, knockout: 3, check: false }, round1());
    await swissAfterResult(T);
    expect([sw().koDrawn, ko().length]).toEqual([true, 3]);
  });
  test('a game reopened between the result’s read and the knockout’s own read → no knockout from the old table; the next result draws it', async () => {
    seed({ rounds: 1, paired: 1, knockout: 3, check: false }, round1());
    let n = 0;
    // the 2nd read of the games (swissSeedKnockout's own swissContext): a correction being saved has just reopened a game
    hook = (t, op, q) => { if (t === 'matches' && op === 'select' && q.cols === CTX_GAMES && ++n === 2) db.t('matches')[0]!.status = 'live'; };
    await swissAfterResult(T);
    expect(n).toBeGreaterThanOrEqual(2);
    hook = null;
    expect([!!sw().koDrawn, ko().length]).toEqual([false, 0]);
    db.t('matches')[0]!.status = 'completed'; // the correction's result saved
    await swissAfterResult(T);
    expect([sw().koDrawn, ko().length]).toEqual([true, 3]);
  });
});

describe('B1 class · Publish’s put-back checked', () => {
  /** the publish's games not written, and then its put-back (the 2nd settings write) fails too */
  const failBoth = () => { let w = 0; hook = (t, op) => ((t === 'matches' && op === 'insert') || (t === 'tournaments' && op === 'update' && ++w === 2) ? { message: 'write failed' } : null); };
  test('control: the insert fails, the put-back lands → 503 PUBLISH_FAILED (not partial), still waiting on the desk', async () => {
    seed({ draft: draft1 });
    hook = (t, op) => (t === 'matches' && op === 'insert' ? { message: 'insert failed' } : null);
    const r = await publish();
    expect([r.statusCode, r.body.code, r.body.partial ?? null]).toEqual([503, 'PUBLISH_FAILED', null]);
    expect([sw().paired, sw().draft?.round]).toEqual([0, 1]);
  });
  test('round 1: the put-back fails too → partial, "Make the draw again" (never "still waiting here")', async () => {
    seed({ draft: draft1 });
    failBoth();
    const r = await publish();
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'PUBLISH_FAILED', true]);
    expect(r.body.error).toBe('Round 1 couldn’t be published — its games weren’t saved, and it couldn’t be put back on this desk just now. Make the draw again.');
    expect([sw().paired, sw().draft]).toEqual([1, undefined]);
  });
  test('…and the hourly sweep never pairs on from a round 1 with no games', async () => {
    seed({ draft: draft1 });
    failBoth();
    await publish();
    hook = null;
    await sweepStalledDraws();
    expect([sw().paired, sw().draft]).toEqual([1, undefined]);
    expect(db.t('matches')).toEqual([]);
  });
  test('round 2: the put-back fails too → partial, back on the desk within the hour; the sweep puts it there', async () => {
    seed({ paired: 1, draft: { round: 2, pairs: [{ white: p(1), black: p(5) }, { white: p(3), black: p(2) }, { white: p(4), black: p(6) }], bye: null } }, round1());
    failBoth();
    const r = await publish();
    hook = null;
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'PUBLISH_FAILED', true]);
    expect(r.body.error).toBe('Round 2 couldn’t be published — its games weren’t saved. It comes back to this desk to check within the hour.');
    expect([sw().paired, sw().draft]).toEqual([2, undefined]);
    await sweepStalledDraws();
    expect([sw().paired, sw().draft?.round]).toEqual([1, 2]);
  });
});

describe('B1 class · a swap in a published round is all or nothing', () => {
  const published = () => seed({ paired: 1, draft: undefined }, [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => game(i, a!, b!, 1, { status: 'scheduled', winner_team_id: null })));
  const boards = () => db.t('matches').map((m) => [m.team_a_id, m.team_b_id]);
  const swap = async () => { const r = res(); await swapSwissPairing({ userId: ORG, params: { id: T }, body: { round: 1, a: p(4), b: p(2) } } as any, r); return r; };
  test('control → 200, Player 4 and Player 2 swapped', async () => {
    published();
    const r = await swap();
    expect(r.statusCode).toBe(200);
    expect(boards()).toEqual([[p(1), p(2)], [p(5), p(4)], [p(3), p(6)]]);
  });
  test('the 2nd board’s write fails → 503 SWAP_NOT_SAVED, the 1st board put back (no player on two boards)', async () => {
    published();
    const before = boards();
    let n = 0;
    hook = (t, op, q) => (t === 'matches' && op === 'update' && q.set && 'team_b_id' in q.set && ++n === 2 ? { message: 'write failed' } : null);
    const r = await swap();
    expect([r.statusCode, r.body.code, r.body.partial ?? null]).toEqual([503, 'SWAP_NOT_SAVED', null]);
    expect(boards()).toEqual(before);
  });
  test('…and the put-back fails too → partial, "Check this round’s pairings"', async () => {
    published();
    let n = 0;
    hook = (t, op, q) => (t === 'matches' && op === 'update' && q.set && 'team_b_id' in q.set && ++n >= 2 ? { message: 'write failed' } : null);
    const r = await swap();
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'SWAP_NOT_SAVED', true]);
    expect(r.body.error).toContain('Check this round’s pairings');
  });
  test('a board’s line-up not cleared → 503, the boards put back', async () => {
    published();
    const before = boards();
    db.t('match_participants').push({ id: 'mp1', match_id: 'r1m0', user_id: 'u1', team_id: p(4) });
    hook = (t, op) => (t === 'match_participants' && op === 'select' ? { message: 'read failed' } : null); // deleteMatching's own read of the rows
    const r = await swap();
    expect([r.statusCode, r.body.code]).toEqual([503, 'SWAP_NOT_SAVED']);
    expect(boards()).toEqual(before);
  });
});
