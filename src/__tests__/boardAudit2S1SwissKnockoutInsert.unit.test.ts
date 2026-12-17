/**
 * Board audit round 2 · S1 (the closing audit's own test, kept): harness copied from boardAuditA3A4SwissPublish.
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

// S1 (closing audit): the A4 class one step further — the Swiss's knockout (top N after the last round) is CLAIMED
// (settings.swiss.koDrawn = true) before its games are inserted (swissSeedKnockout → insertSingleElim). A failed insert:
// is the claim put back so the next result / a retry draws it, or is the Swiss left "knockout drawn" with no knockout?
test('S1: the knockout games are not written → the knockout is drawn on the next try (never "drawn" with no games)', async () => {
  const r1 = [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => ({ id: `m${i}`, tournament_id: T, team_a_id: p(a!), team_b_id: p(b!), winner_team_id: p(a!), status: 'completed', score_summary: {}, scheduled_at: '2026-12-20T04:30:00Z', round: 1, match_no: i, bracket: null, voided_at: null }));
  seed({ rounds: 1, paired: 1, check: false, knockout: 4 }, undefined, {}, r1);
  failInsert = true;
  let threw = false;
  await swissAfterResult(T).catch(() => { threw = true; });
  const afterFail = { threw, koDrawn: !!sw().koDrawn, ko: db.t('matches').filter((m) => m.bracket === 'ko').length };
  failInsert = false;
  await swissAfterResult(T).catch(() => undefined); // the next result / retry
  const ko = db.t('matches').filter((m) => m.bracket === 'ko' && !m.deleted_at);
  // eslint-disable-next-line no-console
  console.log('S1', JSON.stringify({ afterFail, afterRetry: { koDrawn: !!sw().koDrawn, ko: ko.length } }));
  expect(ko.length).toBeGreaterThan(0);
  // round 2: put back at once (not only by a later sweep) — no "drawn" with no games in between, and nothing half-drawn
  expect(afterFail.koDrawn).toBe(false);
  expect(afterFail.ko).toBe(0);
  expect(sw().koDrawn).toBe(true);
});

test('S1 control: the insert works → the knockout is drawn (top 4: two semi-finals + the final)', async () => {
  const r1 = [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => ({ id: `m${i}`, tournament_id: T, team_a_id: p(a!), team_b_id: p(b!), winner_team_id: p(a!), status: 'completed', score_summary: {}, scheduled_at: '2026-12-20T04:30:00Z', round: 1, match_no: i, bracket: null, voided_at: null }));
  seed({ rounds: 1, paired: 1, check: false, knockout: 4 }, undefined, {}, r1);
  await swissAfterResult(T);
  expect(sw().koDrawn).toBe(true);
  expect(db.t('matches').filter((m) => m.bracket === 'ko').length).toBeGreaterThan(0);
});
