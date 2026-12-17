/**
 * Board audit round 1 (17 Dec 2026) · the Pairings desk's Publish.
 *  A3 — Publish never publishes pairings nobody checked: a round re-paired at Publish (a player approved by another path
 *       while the desk was open, e.g. a direct add; or one who withdrew) is NOT published — 409 DRAFT_CHANGED, the round
 *       is saved as re-paired and waits; and a round that is not what the desk showed (`seen`, its key: a swap or a bye
 *       made on another phone) is not published either. Published only once seen.
 *  A4 — a round whose games could not be written is put back on the desk (draft + "paired" as they were), and Publish
 *       says so (503 PUBLISH_FAILED) — never `ok` with no round 1 and no draft. Sibling: an automatic later round whose
 *       games were not written puts "paired" back (never paired with no games).
 *  B2 — Publish of round 1 when the schedule no longer fits: 400 SCHEDULE_CAPACITY, nothing written, the round waits.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
let failInsert = false;
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => fakeDb(seed, { fail: (t, op) => (failInsert && t === 'matches' && op === 'insert' ? { message: 'insert failed', code: '57014' } : null) });
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), isPairingsArbiter: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess' })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'chess') }));
jest.mock('../utils/entryLineups', () => ({ fillEntryLineups: jest.fn(async () => undefined) }));
// as ch020SwissRound1Publish: the fake database can't read a three-level json path, so the compare-and-set narrow is off
jest.mock('../utils/settingsKeys', () => {
  const actual = jest.requireActual('../utils/settingsKeys');
  return { ...actual, writeSettings: (id: string, build: unknown, opts: Record<string, unknown> = {}) => actual.writeSettings(id, build, { ...opts, narrow: undefined }) };
});
// eslint-disable-next-line import/first
import { publishSwissRound, getSwiss, swapSwissPairing } from '../controllers/swiss.controller';
// eslint-disable-next-line import/first
import { swissAfterResult } from '../controllers/tournaments.controller';

const T = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const p = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const entry = (i: number, status = 'approved') => ({ id: `e${i}`, tournament_id: T, team_id: p(i), status, seed: i, entered_at: `2026-12-0${i}T00:00:00Z`, club: null, team: { id: p(i), name: `Player ${i}` } });
const draft1 = { round: 1, pairs: [{ white: p(1), black: p(4) }, { white: p(5), black: p(2) }, { white: p(3), black: p(6) }], bye: null };
const seed = (sw: Record<string, unknown>, entries = [1, 2, 3, 4, 5, 6].map((i) => entry(i)), extra: Record<string, unknown> = {}, matches: Array<Record<string, unknown>> = []) => {
  failInsert = false;
  db = mkDb({
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: 's', format: 'swiss', created_by: ORG, status: 'upcoming', fixtures_generated: true, entry_kind: 'singles', parent_id: null, is_parent: false,
      start_date: '2026-12-20', end_date: '2026-12-21', daily_start_time: '10:00', daily_end_time: '20:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 3, ground_names: ['Board 1', 'Board 2', 'Board 3'],
      venue: 'Hall', city_id: null, match_rules: { default: { baseMinutes: 15, incrementSeconds: 10, drawAllowed: true } }, tiebreaker_rules: ['buchholz'],
      settings: { v: 1, swiss: { rounds: 5, check: true, paired: 0, tpn: [1, 2, 3, 4, 5, 6].map(p), ...sw } }, updated_at: '2026-12-16T00:00:00Z', ...extra }],
    tournament_entries: entries, matches, sports: [{ id: 's', slug: 'chess' }], swiss_bye_requests: [],
  });
};
const sw = () => db.t('tournaments')[0]!.settings.swiss;
const publish = async (body: Record<string, unknown> = {}) => { const r = res(); await publishSwissRound({ userId: ORG, params: { id: T }, body } as any, r); return r; };
const desk = async () => { const r = res(); await getSwiss({ userId: ORG, params: { id: T } } as any, r); return r.body; };
const seatedIn = (d: { pairs: Array<{ white: string; black: string }>; bye: string | null }) => [...d.pairs.flatMap((x) => [x.white, x.black]), ...(d.bye ? [d.bye] : [])].sort();

describe('A3 · Publish never publishes a round nobody checked', () => {
  test('the desk shows the waiting round with its key', async () => {
    seed({ draft: draft1 });
    const d = await desk();
    expect(typeof d.draft.key).toBe('string');
    expect(d.draft.key.length).toBeGreaterThanOrEqual(8);
  });

  test('a player approved by another path while the desk was open: Publish refuses (DRAFT_CHANGED), the re-paired round waits; once seen it is published', async () => {
    seed({ draft: draft1 });
    const seen = (await desk()).draft.key;
    db.t('tournament_entries').push(entry(7)); // e.g. a direct add: approved without the entry change that re-pairs
    const r = await publish({ seen });
    expect([r.statusCode, r.body.code]).toEqual([409, 'DRAFT_CHANGED']);
    expect(r.body.error).toMatch(/^Round 1 was paired again: a player entered or withdrew while you were checking it\./);
    expect(db.t('matches')).toHaveLength(0); // nothing published
    expect(sw().paired).toBe(0);
    expect(seatedIn(sw().draft)).toEqual([1, 2, 3, 4, 5, 6, 7].map(p).sort()); // the round waits, re-paired
    const again = await desk();
    expect(again.draft.key).toBe(r.body.key);
    const ok = await publish({ seen: again.draft.key });
    expect([ok.statusCode, ok.body]).toEqual([200, { ok: true, round: 1 }]);
    expect(db.t('matches').filter((m) => m.round === 1).flatMap((m) => [m.team_a_id, m.team_b_id]).filter(Boolean)).toContain(p(7));
  });

  test('an app that sends no key is still refused a re-paired round (the server re-pairs it, then asks)', async () => {
    seed({ draft: draft1 });
    db.t('tournament_entries').push(entry(7));
    const r = await publish({});
    expect([r.statusCode, r.body.code]).toEqual([409, 'DRAFT_CHANGED']);
    expect(db.t('matches')).toHaveLength(0);
  });

  test('a swap made on another phone after this desk was read: Publish with the old key refuses; with the new one it goes', async () => {
    seed({ draft: draft1 });
    const seen = (await desk()).draft.key;
    const s = res();
    await swapSwissPairing({ userId: ORG, params: { id: T }, body: { round: 1, a: p(4), b: p(2) } } as any, s); // the other arbiter's swap
    expect(s.statusCode).toBe(200);
    const r = await publish({ seen });
    expect([r.statusCode, r.body.code]).toEqual([409, 'DRAFT_CHANGED']);
    expect(r.body.error).toMatch(/changed while you were checking them \(a player entered or withdrew, or a swap or a bye was made on another phone\)/);
    expect(db.t('matches')).toHaveLength(0);
    const ok = await publish({ seen: (await desk()).draft.key });
    expect(ok.statusCode).toBe(200);
    expect(db.t('matches').filter((m) => m.round === 1)).toHaveLength(3);
  });

  test('control: the round the desk showed is published as shown', async () => {
    seed({ draft: draft1 });
    const r = await publish({ seen: (await desk()).draft.key });
    expect([r.statusCode, r.body]).toEqual([200, { ok: true, round: 1 }]);
    expect(db.t('matches').filter((m) => m.round === 1).map((m) => [m.team_a_id, m.team_b_id])).toEqual(draft1.pairs.map((x) => [x.white, x.black]));
  });
});

describe('A4 · a round whose games are not written is not "published"', () => {
  test('round 1: the insert fails → 503, the round still waits on the desk (draft and paired as they were), no bye request declined', async () => {
    seed({ draft: draft1, requests: {} });
    db.t('swiss_bye_requests').push({ id: 'q1', tournament_id: T, team_id: p(1), round: 1, kind: 'half', status: 'pending' });
    failInsert = true;
    const r = await publish({});
    expect([r.statusCode, r.body.code]).toEqual([503, 'PUBLISH_FAILED']);
    expect(r.body.error).toBe('Round 1 couldn’t be published — its games weren’t saved. It is still waiting here; try again.');
    expect(sw().paired).toBe(0);
    expect(sw().draft).toEqual(draft1);
    expect(db.t('swiss_bye_requests')[0]!.status).toBe('pending');
    failInsert = false;
    const ok = await publish({});
    expect([ok.statusCode, ok.body]).toEqual([200, { ok: true, round: 1 }]);
    expect(db.t('matches').filter((m) => m.round === 1).length).toBeGreaterThan(0);
  });

  test('round 2 by the desk: the same', async () => {
    const r1 = [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => ({ id: `m${i}`, tournament_id: T, team_a_id: p(a!), team_b_id: p(b!), winner_team_id: p(a!), status: 'completed', score_summary: {}, scheduled_at: '2026-12-20T04:30:00Z', round: 1, match_no: i, bracket: null, voided_at: null }));
    const d2 = { round: 2, pairs: [{ white: p(1), black: p(3) }, { white: p(2), black: p(5) }, { white: p(6), black: p(4) }], bye: null };
    seed({ paired: 1, draft: d2 }, undefined, {}, r1);
    failInsert = true;
    const r = await publish({});
    expect([r.statusCode, r.body.code]).toEqual([503, 'PUBLISH_FAILED']);
    expect(sw().paired).toBe(1);
    expect(sw().draft).toEqual(d2);
  });

  test('sibling: an automatic round 2 (no check) whose games are not written → "paired" goes back to 1', async () => {
    const r1 = [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => ({ id: `m${i}`, tournament_id: T, team_a_id: p(a!), team_b_id: p(b!), winner_team_id: p(a!), status: 'completed', score_summary: {}, scheduled_at: '2026-12-20T04:30:00Z', round: 1, match_no: i, bracket: null, voided_at: null }));
    seed({ paired: 1, check: false }, undefined, {}, r1);
    failInsert = true;
    await swissAfterResult(T);
    expect(sw().paired).toBe(1);
    expect(db.t('matches').filter((m) => m.round === 2)).toHaveLength(0);
    failInsert = false;
    await swissAfterResult(T); // the next try pairs it
    expect(sw().paired).toBe(2);
    expect(db.t('matches').filter((m) => m.round === 2)).toHaveLength(3);
  });
});

describe('B2 · Publish of round 1 when the schedule no longer fits', () => {
  test('400 SCHEDULE_CAPACITY, nothing written, the round still waits', async () => {
    // one board, one hour a day over one day: three games can't fit
    seed({ draft: draft1 }, undefined, { ground_count: 1, ground_names: ['Board 1'], daily_start_time: '10:00', daily_end_time: '11:00', end_date: '2026-12-20' });
    const r = await publish({});
    expect([r.statusCode, r.body.code]).toEqual([400, 'SCHEDULE_CAPACITY']);
    expect(db.t('matches')).toHaveLength(0);
    expect(sw().paired).toBe(0);
    expect(sw().draft).toEqual(draft1);
  });
});
