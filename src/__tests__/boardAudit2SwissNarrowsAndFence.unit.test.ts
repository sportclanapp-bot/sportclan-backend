/**
 * Board audit round 2 (17 Dec 2026) · the Swiss compare-and-set narrows tested AS WRITTEN (the fake database reads json
 * paths of any length here — `jsonPaths` — so writeSettings is not mocked with its narrow off, as the round-1 tests had to).
 *  OC-2 — Publish's put-back (round 1's games not written) aims at the state it wrote: the round waits again, never lost.
 *  OC-3 — an automatic round's put-back likewise: "paired" goes back, so the next result pairs it.
 *  A2 race — a correction being saved FENCES the pairing state it checked (settings.swiss.fence): a pairing that read the
 *  tournament before the fence is refused at its claim (nothing paired from the old result); Publish says why; a game the
 *  pairing read finds reopened stops it; the fence is written only while the state is what the correction checked.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
let failInsert = false;
/** run once before the next tournaments update (a correction's fence landing between a pairing's read and its claim) */
let beforeClaim: (() => void) | null = null;
/** run once before the n-th matches select (a game reopened between two reads) */
let onMatchesSelect: { n: number; run: () => void } | null = null;
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => fakeDb(seed, {
  jsonPaths: true,
  fail: (t, op) => {
    if (t === 'tournaments' && op === 'update' && beforeClaim) { const f = beforeClaim; beforeClaim = null; f(); }
    if (t === 'matches' && op === 'select' && onMatchesSelect && --onMatchesSelect.n === 0) { const f = onMatchesSelect.run; onMatchesSelect = null; f(); }
    return failInsert && t === 'matches' && op === 'insert' ? { message: 'insert failed', code: '57014' } : null;
  },
});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), isPairingsArbiter: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess' })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'chess') }));
jest.mock('../utils/entryLineups', () => ({ fillEntryLineups: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { publishSwissRound } from '../controllers/swiss.controller';
// eslint-disable-next-line import/first
import { swissAfterResult } from '../controllers/tournaments.controller';

// (required when used: the code before the fix has no fence, and each test fails alone, not the file)
const impactMod = () => require('../utils/swissCorrectionImpact') as {
  swissPairingState?: (sw: unknown) => string; fenceSwissPairings?: (tid: string, state: string) => Promise<boolean>;
};

const T = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const p = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const entry = (i: number, status = 'approved') => ({ id: `e${i}`, tournament_id: T, team_id: p(i), status, seed: i, entered_at: `2026-12-0${i}T00:00:00Z`, club: null, team: { id: p(i), name: `Player ${i}` } });
const draft1 = { round: 1, pairs: [{ white: p(1), black: p(4) }, { white: p(5), black: p(2) }, { white: p(3), black: p(6) }], bye: null };
const round1 = () => [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => ({ id: `m${i}`, tournament_id: T, team_a_id: p(a!), team_b_id: p(b!), winner_team_id: p(a!), status: 'completed', score_summary: {}, scheduled_at: '2026-12-20T04:30:00Z', round: 1, match_no: i, bracket: null, voided_at: null }));
const seed = (sw: Record<string, unknown>, matches: Array<Record<string, unknown>> = []) => {
  failInsert = false; beforeClaim = null; onMatchesSelect = null;
  db = mkDb({
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: 's', format: 'swiss', created_by: ORG, status: 'upcoming', fixtures_generated: true, entry_kind: 'singles', parent_id: null, is_parent: false,
      start_date: '2026-12-20', end_date: '2026-12-21', daily_start_time: '10:00', daily_end_time: '20:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 3, ground_names: ['Board 1', 'Board 2', 'Board 3'],
      venue: 'Hall', city_id: null, match_rules: { default: { baseMinutes: 15, incrementSeconds: 10, drawAllowed: true } }, tiebreaker_rules: ['buchholz'],
      settings: { v: 1, rev: 'r0', swiss: { rounds: 5, check: true, paired: 0, tpn: [1, 2, 3, 4, 5, 6].map(p), ...sw } }, updated_at: '2026-12-16T00:00:00Z' }],
    tournament_entries: [1, 2, 3, 4, 5, 6].map((i) => entry(i)), matches, sports: [{ id: 's', slug: 'chess' }], swiss_bye_requests: [],
  });
};
const sw = () => db.t('tournaments')[0]!.settings.swiss;
const publish = async (body: Record<string, unknown> = {}) => { const r = res(); await publishSwissRound({ userId: ORG, params: { id: T }, body } as any, r); return r; };
const fenceNow = () => { db.t('tournaments')[0]!.settings = { ...db.t('tournaments')[0]!.settings, rev: 'r-fence', swiss: { ...sw(), fence: 'f1x2y3z4' } }; };

describe('the put-backs, with their narrows as written', () => {
  test('OC-2: Publish of round 1 — its games not written → the round waits on the desk again (paired 0, the draft back), then publishes', async () => {
    seed({ draft: draft1, requests: {} });
    failInsert = true;
    const r = await publish({});
    expect([r.statusCode, r.body.code]).toEqual([503, 'PUBLISH_FAILED']);
    expect(sw().paired).toBe(0);
    expect(sw().draft).toEqual(draft1);
    failInsert = false;
    const ok = await publish({});
    expect([ok.statusCode, ok.body]).toEqual([200, { ok: true, round: 1 }]);
    expect(sw().paired).toBe(1);
  });

  test('OC-3: an automatic round 2 — its games not written → "paired" goes back to 1, and the next result pairs it', async () => {
    seed({ paired: 1, check: false }, round1());
    failInsert = true;
    await swissAfterResult(T).catch(() => undefined);
    expect(sw().paired).toBe(1);
    expect(db.t('matches').filter((m) => m.round === 2 && !m.deleted_at)).toHaveLength(0);
    failInsert = false;
    await swissAfterResult(T);
    expect(sw().paired).toBe(2);
    expect(db.t('matches').filter((m) => m.round === 2 && !m.deleted_at)).toHaveLength(3);
  });
});

describe('the A2 race: a correction being saved fences the pairing state it checked', () => {
  test('a fence landing between the pairing\'s read and its claim → nothing paired from the old result', async () => {
    seed({ paired: 1, check: false }, round1());
    beforeClaim = fenceNow;
    await swissAfterResult(T);
    expect(sw().paired).toBe(1);
    expect(db.t('matches').filter((m) => m.round === 2)).toHaveLength(0);
    // control: once the correction is saved its own result pairs the round (the fence read is the current one)
    await swissAfterResult(T);
    expect(sw().paired).toBe(2);
    expect(db.t('matches').filter((m) => m.round === 2)).toHaveLength(3);
  });

  test('a round-2 draft read before the fence → not written (the desk is not given pairings from the old result)', async () => {
    seed({ paired: 1, check: true }, round1());
    beforeClaim = fenceNow;
    await swissAfterResult(T);
    expect(sw().draft ?? null).toBeNull();
  });

  test('Publish read before the fence → 409 DRAFT_CHANGED, said why; nothing published', async () => {
    seed({ draft: draft1, requests: {} });
    beforeClaim = fenceNow;
    const r = await publish({});
    expect([r.statusCode, r.body.code]).toEqual([409, 'DRAFT_CHANGED']);
    expect(r.body.error).toContain('corrected');
    expect(sw().paired).toBe(0);
    expect(db.t('matches').filter((m) => m.round === 1)).toHaveLength(0);
  });

  test('a game the pairing read finds reopened (the correction claimed it after the unplayed count) → no round paired', async () => {
    seed({ paired: 1, check: false }, round1());
    // the 1st matches read is the unplayed count (all finished); before the 2nd (the round's games) a correction reopens m0
    onMatchesSelect = { n: 2, run: () => { db.t('matches').find((m) => m.id === 'm0')!.status = 'live'; } };
    await swissAfterResult(T);
    expect(sw().paired).toBe(1);
    expect(db.t('matches').filter((m) => m.round === 2)).toHaveLength(0);
  });

  test('the fence is written only while the pairing state is what the correction checked', async () => {
    const { swissPairingState, fenceSwissPairings } = impactMod();
    expect(typeof fenceSwissPairings).toBe('function');
    seed({ paired: 1, check: false }, round1());
    const checked = swissPairingState!(sw());
    // round 2 paired since the check → refused, no fence
    db.t('tournaments')[0]!.settings = { ...db.t('tournaments')[0]!.settings, swiss: { ...sw(), paired: 2 } };
    expect(await fenceSwissPairings!(T, checked)).toBe(false);
    expect(sw().fence).toBeUndefined();
    // as checked → fenced
    db.t('tournaments')[0]!.settings = { ...db.t('tournaments')[0]!.settings, swiss: { ...sw(), paired: 1 } };
    expect(await fenceSwissPairings!(T, checked)).toBe(true);
    expect(typeof sw().fence).toBe('string');
  });
});
