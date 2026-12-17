/**
 * Board audit round 2 (17 Dec 2026, the S1 class) · draws claimed before their games were written: a failed write puts
 * the claim back and takes the partial rows out, and the next try (or the hourly sweep) draws it whole.
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
let hook: ((t: string, op: Op) => { message: string; code?: string } | null) | null = null;
let db = fakeDb();
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => { hook = null; return fakeDb(seed, { jsonPaths: true, fail: (t, op) => hook?.(t, op) ?? null }); };
/** Fail the n-th (1-based) `op` on `table`, once. */
const failNth = (table: string, op: Op, n: number) => {
  let seen = 0;
  hook = (t, o) => (t === table && o === op && ++seen === n ? { message: 'write failed', code: '57014' } : null);
};
let mockSlug = 'cricket';
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), swissDeskPeople: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => mockSlug) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { seedPlayoffs, generateFixtures, nextBoxRound, maybeSeedKnockout, sweepStalledDraws } from '../controllers/tournaments.controller';

const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const tour = () => db.t('tournaments')[0]!;
const koRows = () => db.t('matches').filter((m) => m.bracket === 'ko');
const archived = () => db.t('deleted_records').filter((r) => r.table_name === 'matches');
beforeEach(() => { mockSlug = 'cricket'; hook = null; jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

/* ---- a finished league of four (T1 > T2 > T3 > T4) with IPL play-offs ---- */
const TEAMS = ['T1', 'T2', 'T3', 'T4'];
const lg = (id: string, a: string, b: string, round: number) => ({ id, tournament_id: 'L', team_a_id: a, team_b_id: b, winner_team_id: a, status: 'completed', voided_at: null, bracket: null, group_label: null, round, match_no: 0, overs: null, scheduled_at: '2026-12-01T10:00:00Z', score_summary: {} });
const league = (playoffs: Record<string, unknown>) => mkDb({
  tournaments: [{ id: 'L', name: 'League', format: 'league', sport_id: 's', created_by: 'org', status: 'live', fixtures_generated: true, settings: { v: 1, playoffs }, tiebreaker_rules: [], match_rules: null, entry_kind: 'team' }],
  tournament_entries: TEAMS.map((t, i) => ({ id: `e${t}`, tournament_id: 'L', team_id: t, seed: i + 1, status: 'approved', team: { id: t, name: t } })),
  matches: [lg('g1', 'T1', 'T2', 1), lg('g2', 'T1', 'T3', 2), lg('g3', 'T1', 'T4', 3), lg('g4', 'T2', 'T3', 4), lg('g5', 'T2', 'T4', 5), lg('g6', 'T3', 'T4', 6)],
  team_members: [],
});
const NAMES = { T1: 'T1', T2: 'T2', T3: 'T3', T4: 'T4' };

describe('1 · IPL play-offs not fully written', () => {
  // decision 2 (17 Dec 2026): the four are one statement now — it fails whole, nothing is written to take out
  test('the play-offs\' insert fails: "drawn" is cleared and nothing is written; the next try draws all four', async () => {
    db = league({ kind: 'ipl' });
    failNth('matches', 'insert', 1);
    await expect(seedPlayoffs('L', TEAMS, NAMES)).rejects.toThrow('write failed');
    expect(tour().settings.playoffs).toEqual({ kind: 'ipl' });
    expect(koRows()).toHaveLength(0);
    expect(archived()).toHaveLength(0);
    hook = null;
    await seedPlayoffs('L', TEAMS, NAMES);
    expect(tour().settings.playoffs.drawn).toBe(true);
    expect(koRows()).toHaveLength(4);
  });
});

/* ---- generateFixtures ---- */
const G = '11111111-1111-4111-8111-111111111111';
const ids8 = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const groupsSeed = (generated = false) => mkDb({
  tournaments: [{ id: G, name: 'Groups', format: 'groups_knockout', sport_id: 's', created_by: 'org', status: 'upcoming', fixtures_generated: generated, is_parent: false, parent_id: null, entry_kind: 'team', settings: null, match_rules: null,
    start_date: '2027-01-10', end_date: '2027-01-20', daily_start_time: '09:00', daily_end_time: '21:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 4, ground_names: null, venue: null, city_id: null, num_groups: 2, group_size: 4, qualifiers_per_group: 2, updated_at: new Date().toISOString() }],
  tournament_entries: ids8.map((t, i) => ({ id: `e${t}`, tournament_id: G, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', group_label: null, club: null, team: { id: t, name: t } })),
  matches: [], tournament_days: [],
});
const generate = async () => { const r = res(); await generateFixtures({ userId: 'org', params: { id: G }, body: {}, query: {} } as any, r); return r; };

describe('2 · a draw that fails part-way', () => {
  beforeEach(() => { mockSlug = 'football'; });

  // decision 2 (17 Dec 2026): the group games and the knockout are one statement now — it fails whole
  test('the draw\'s insert fails: nothing is written, the claim released, said plainly (503 DRAW_NOT_SAVED); a retry draws 15', async () => {
    db = groupsSeed();
    failNth('matches', 'insert', 1); // the 12 group games and the knockout's 3, together
    const r = await generate();
    expect([r.statusCode, r.body.code]).toEqual([503, 'DRAW_NOT_SAVED']);
    expect(r.body.error).toBe('The draw wasn’t saved, so nothing changed. Try again.');
    expect(tour().fixtures_generated).toBe(false);
    expect(db.t('matches')).toHaveLength(0);
    expect(archived()).toHaveLength(0);
    hook = null;
    const again = await generate();
    expect([again.statusCode, again.body.matchesCreated]).toEqual([200, 15]);
    expect(db.t('matches')).toHaveLength(15);
  });

  test('a failure before this request claimed does not release the claim another request holds', async () => {
    db = groupsSeed(true);
    hook = (t, op) => (t === 'tournament_entries' && op === 'select' ? { message: 'read failed' } : null);
    const r = await generate();
    expect(r.statusCode).toBe(500);
    expect(tour().fixtures_generated).toBe(true);
  });
});

/* ---- box league ---- */
const g = (k: string, box: string, a: string, b: string, w: string) => ({ id: k, tournament_id: 'X', round: 1, group_label: box, team_a_id: a, team_b_id: b, winner_team_id: w, status: 'completed', voided_at: null, score_summary: { team_a_score: w === a ? 2 : 0, team_b_score: w === b ? 2 : 0 }, overs: null });
const SIX = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
const boxSeed = () => mkDb({
  tournaments: [{ id: 'X', name: 'Box', format: 'box', status: 'live', fixtures_generated: true, created_by: 'org', sport_id: 's', settings: { v: 1, box: { round: 1, up: 1, down: 1, size: 3 } }, tiebreaker_rules: [], entry_kind: 'singles', start_date: '2027-01-10' }],
  tournament_entries: SIX.map((t, i) => ({ id: `e${t}`, tournament_id: 'X', team_id: t, group_label: i < 3 ? '1' : '2', seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', team: { name: t } })),
  matches: [g('m1', '1', 'S1', 'S2', 'S1'), g('m2', '1', 'S1', 'S3', 'S1'), g('m3', '1', 'S2', 'S3', 'S2'), g('m4', '2', 'S4', 'S5', 'S4'), g('m5', '2', 'S4', 'S6', 'S4'), g('m6', '2', 'S5', 'S6', 'S5')],
  team_members: [], tournament_days: [], tournament_organisers: [], tournament_changes: [],
});
const next = async () => { const r = res(); await nextBoxRound({ userId: 'org', params: { id: 'X' }, body: {}, query: {} } as any, r); return r; };

describe('3 · next box round: a throw after the claim', () => {
  test('a read fails after the round is claimed: 503 ROUND_NOT_SAVED, still round 1; a retry starts round 2', async () => {
    mockSlug = 'badminton';
    db = boxSeed();
    hook = (t, op) => (t === 'tournament_entries' && op === 'select' ? { message: 'read failed' } : null);
    const r = await next();
    expect([r.statusCode, r.body.code]).toEqual([503, 'ROUND_NOT_SAVED']);
    expect(tour().settings.box.round).toBe(1);
    expect(db.t('matches')).toHaveLength(6);
    hook = null;
    const again = await next();
    expect(again.statusCode).toBe(200);
    expect(tour().settings.box.round).toBe(2);
    expect(db.t('matches').filter((m) => m.round === 2)).toHaveLength(6);
  });
});

/* ---- groups → knockout seeding ---- */
const gm = (id: string, label: string, a: string, b: string) => ({ id, tournament_id: 'K', round: 0, group_label: label, team_a_id: a, team_b_id: b, winner_team_id: a, status: 'completed', voided_at: null, score_summary: { A: { score: 2 }, B: { score: 0 } }, overs: null, bracket: null });
const slot = (id: string, no: number, a: string, b: string) => ({ id, tournament_id: 'K', round: 1, match_no: no, group_label: null, bracket: null, team_a_id: null, team_b_id: null, team_a_name: a, team_b_name: b, status: 'scheduled', voided_at: null, next_match_id: 'f', next_slot: no ? 'B' : 'A' });
const seedKo = () => mkDb({
  tournaments: [{ id: 'K', format: 'groups_knockout', sport_id: 's', status: 'live', settings: null, tiebreaker_rules: [], num_groups: 2, group_size: 2, qualifiers_per_group: 2 }],
  tournament_entries: [['A', 'a1'], ['A', 'a2'], ['B', 'b1'], ['B', 'b2']].map(([l, t]) => ({ id: `e${t}`, tournament_id: 'K', team_id: t, group_label: l, club: null, status: 'approved', team: { id: t, name: t } })),
  matches: [gm('g1', 'A', 'a1', 'a2'), gm('g2', 'B', 'b1', 'b2'), slot('k1', 0, 'Winner A', 'Runner-up B'), slot('k2', 1, 'Winner B', 'Runner-up A')],
});
const slots = () => db.t('matches').filter((m) => m.round === 1).map((m) => [m.id, m.team_a_id, m.team_b_id, m.team_a_name, m.team_b_name]);
const EMPTY = [['k1', null, null, 'Winner A', 'Runner-up B'], ['k2', null, null, 'Winner B', 'Runner-up A']];

describe('4 · knockout seeding not fully written', () => {
  test('the second slot fails: the first goes back to its place names; the next try seeds both', async () => {
    mockSlug = 'football';
    db = seedKo();
    failNth('matches', 'update', 2);
    await expect(maybeSeedKnockout('K')).rejects.toThrow(/wasn’t seeded/);
    expect(slots()).toEqual(EMPTY);
    hook = null;
    await maybeSeedKnockout('K');
    const after = slots();
    expect(after.flatMap((s) => [s[1], s[2]]).sort()).toEqual(['a1', 'a2', 'b1', 'b2']);
  });
});

/* ---- the hourly sweep ---- */
describe('12 · sweepStalledDraws draws what was claimed and never written', () => {
  test('a Swiss marked koDrawn with no knockout game, every round played: the knockout is drawn', async () => {
    mockSlug = 'chess';
    const P = (i: number) => `00000000-0000-4000-8000-${String(900 + i).padStart(12, '0')}`;
    const sw = (id: string, round: number, a: number, b: number, w: number) => ({ id, tournament_id: 'W', round, match_no: Number(id.slice(1)), bracket: null, voided_at: null, status: 'completed', scheduled_at: '2026-11-01T10:00:00Z', overs: null,
      team_a_id: P(a), team_b_id: P(b), winner_team_id: P(w), score_summary: { A: { score: w === a ? 1 : 0 }, B: { score: w === b ? 1 : 0 } } });
    db = mkDb({
      tournaments: [{ id: 'W', name: 'Swiss', format: 'swiss', sport_id: 's', created_by: 'org', status: 'live', fixtures_generated: true, settings: { swiss: { rounds: 2, paired: 2, knockout: 4, koDrawn: true, tpn: [1, 2, 3, 4].map(P) } }, tiebreaker_rules: [], match_rules: null, entry_kind: 'singles' }],
      tournament_entries: [1, 2, 3, 4].map((i) => ({ tournament_id: 'W', team_id: P(i), status: 'approved', seed: i, entered_at: null, club: null, team: { id: P(i), name: `P${i}` } })),
      matches: [sw('s1', 1, 1, 3, 1), sw('s2', 1, 2, 4, 2), sw('s3', 2, 1, 2, 1), sw('s4', 2, 3, 4, 3)],
    });
    const out = await sweepStalledDraws();
    expect(out).toEqual({ retried: 1 });
    expect(koRows()).toHaveLength(3);
    expect(tour().settings.swiss.koDrawn).toBe(true);
    expect((await sweepStalledDraws()).retried).toBe(0); // idempotent
    expect(koRows()).toHaveLength(3);
  });

  test('a league marked playoffs.drawn with no play-off game: the claim is cleared and the four are drawn', async () => {
    db = league({ kind: 'ipl', drawn: true });
    const out = await sweepStalledDraws();
    expect(out).toEqual({ retried: 1 });
    expect(koRows()).toHaveLength(4);
    expect(tour().settings.playoffs.drawn).toBe(true);
  });
});
