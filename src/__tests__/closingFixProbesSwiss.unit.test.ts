/**
 * Closing check (18 Dec 2026) · probes for my mutants that SURVIVED the builder's tests (harness from
 * boardAudit2SwissNarrowsAndFence: jsonPaths on, a hook that runs once before the next tournaments update).
 * Each probe passes on 46125a8d as built; it is aimed at one survivor (named), so a FAIL under that mutant proves the
 * mutant is not equivalent — i.e. the behaviour is real and the builder's tests do not hold it.
 *   P1 · CC-S1a  a Swiss knockout with a bye whose write fails: every knockout row goes back out, "drawn" cleared
 *   P3 · CC-FENCE-b  a correction's fence landing between the knockout's read and its claim: no knockout from the old table
 *   P7 · CC-R1a  the gate's fence lost AND its re-read fails: 503, never "go ahead"
 *   P8 · CC-R1b  the waiting round's names read fails: the warning read fails (never "Player")
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
let beforeClaim: (() => void) | null = null;
let failUpdateMatches = false;
let failTeamsRead = false;
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => fakeDb(seed, {
  jsonPaths: true,
  fail: (t, op) => {
    if (t === 'tournaments' && op === 'update' && beforeClaim) { const f = beforeClaim; beforeClaim = null; f(); }
    if (failUpdateMatches && t === 'matches' && op === 'update') return { message: 'write failed' };
    if (failTeamsRead && t === 'teams' && op === 'select') return { message: 'read failed' };
    return null;
  },
});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), isPairingsArbiter: jest.fn(async () => false), tournamentOrganiserIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess' })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'chess') }));
jest.mock('../utils/entryLineups', () => ({ fillEntryLineups: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { swissAfterResult } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { laterRoundsGate, adjustmentImpactRead, ImpactReadError } from '../utils/swissCorrectionImpact';

const T = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const p = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const entry = (i: number) => ({ id: `e${i}`, tournament_id: T, team_id: p(i), status: 'approved', seed: i, entered_at: `2026-12-0${i}T00:00:00Z`, club: null, team: { id: p(i), name: `Player ${i}` } });
const round1 = () => [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => ({ id: `m${i}`, tournament_id: T, team_a_id: p(a!), team_b_id: p(b!), team_a_name: `Player ${a}`, team_b_name: `Player ${b}`, winner_team_id: p(a!), status: 'completed', score_summary: {}, scheduled_at: '2026-12-20T04:30:00Z', round: 1, match_no: i, bracket: null, voided_at: null }));
const seed = (sw: Record<string, unknown>, matches: Array<Record<string, unknown>> = []) => {
  beforeClaim = null; failUpdateMatches = false; failTeamsRead = false;
  db = mkDb({
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: 's', format: 'swiss', created_by: ORG, status: 'live', fixtures_generated: true, entry_kind: 'singles', parent_id: null, is_parent: false,
      start_date: '2026-12-20', end_date: '2026-12-21', daily_start_time: '10:00', daily_end_time: '20:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 3, ground_names: ['Board 1', 'Board 2', 'Board 3'],
      venue: 'Hall', city_id: null, match_rules: { default: { baseMinutes: 15, incrementSeconds: 10, drawAllowed: true } }, tiebreaker_rules: ['buchholz'],
      settings: { v: 1, rev: 'r0', swiss: { rounds: 5, check: false, paired: 0, tpn: [1, 2, 3, 4, 5, 6].map(p), ...sw } }, updated_at: '2026-12-16T00:00:00Z' }],
    tournament_entries: [1, 2, 3, 4, 5, 6].map((i) => entry(i)), matches, sports: [{ id: 's', slug: 'chess' }], swiss_bye_requests: [],
    teams: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ id: p(i), name: `Player ${i}` })), team_members: [], tournament_organisers: [],
  });
};
const sw = () => db.t('tournaments')[0]!.settings.swiss;
const fenceNow = () => { db.t('tournaments')[0]!.settings = { ...db.t('tournaments')[0]!.settings, rev: 'r-fence', swiss: { ...sw(), fence: 'f1x2y3z4' } }; };
const ko = () => db.t('matches').filter((m) => m.bracket === 'ko' && !m.deleted_at);
beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

test('P1 control: a top-3 knockout after the Swiss is drawn (a semi-final, a bye, the final)', async () => {
  seed({ rounds: 1, paired: 1, knockout: 3 }, round1());
  await swissAfterResult(T);
  expect(sw().koDrawn).toBe(true);
  expect(ko().length).toBe(3);
});

test('P1 · CC-S1a: the knockout\'s bye can\'t be written → every knockout row taken back out, "drawn" cleared', async () => {
  seed({ rounds: 1, paired: 1, knockout: 3 }, round1());
  failUpdateMatches = true;
  await swissAfterResult(T).catch(() => undefined);
  failUpdateMatches = false;
  expect(ko().map((m) => m.round)).toEqual([]);
  expect(!!sw().koDrawn).toBe(false);
});

test('P3 · CC-FENCE-b: a correction\'s fence lands between the knockout\'s read and its claim → no knockout from the old table', async () => {
  seed({ rounds: 1, paired: 1, knockout: 4 }, round1());
  beforeClaim = fenceNow;
  await swissAfterResult(T).catch(() => undefined);
  expect([!!sw().koDrawn, ko().length]).toEqual([false, 0]);
  await swissAfterResult(T); // control: the next result (read with the fence) draws it
  expect([!!sw().koDrawn, ko().length]).toEqual([true, 3]);
});

test('P7 · CC-R1a: the fence is lost (paired meanwhile) and the re-read fails → 503, never "go ahead"', async () => {
  seed({ rounds: 5, paired: 2 }, round1());
  const readIt = jest.fn()
    .mockResolvedValueOnce({ impact: null, tournamentId: T, state: 'a state that is not the current one' })
    .mockRejectedValueOnce(new ImpactReadError('the games'));
  const got = await laterRoundsGate(readIt, { later_rounds_ok: true }, 'void');
  expect(readIt).toHaveBeenCalledTimes(2);
  expect(got?.status).toBe(503);
});

test('P8 · CC-R1b: the waiting round\'s players\' names can\'t be read → the warning read fails (never "Player")', async () => {
  seed({ rounds: 5, paired: 1, draft: { round: 2, pairs: [{ white: p(7), black: p(8) }], bye: null } }, round1());
  await expect(adjustmentImpactRead(T, p(7))).resolves.toBeTruthy(); // control: read fine → an impact
  failTeamsRead = true;
  await expect(adjustmentImpactRead(T, p(7))).rejects.toBeInstanceOf(ImpactReadError);
});
