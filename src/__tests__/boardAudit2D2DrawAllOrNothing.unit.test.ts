/**
 * Decision 2 (Dipak, 17 Dec 2026) · "Draw marked before games are saved": every sport's knockout / play-off / bracket
 * generation is all-or-nothing — games saved and the draw marked together, or nothing changes, with a clear error and a
 * retry. Per sport (the 11 the cross-sport check runs), per generator:
 *
 *   - a failed write: 503 DRAW_NOT_SAVED (a draw asked for) or the organisers told (a draw made on its own), nothing kept;
 *     the retry draws it whole;
 *   - the server stopping right after the draw's first games write (nothing after it lands — no clean-up either): the
 *     games are the whole draw (one statement), never part of it; the hourly sweep finishes what was left (byes moved
 *     on, a part-seeded knockout filled, a Swiss round / box round claimed without games put back and drawn).
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
let hook: ((t: string, op: Op, q?: { cols: string | null }) => { message: string; code?: string } | null) | null = null;
let dead = false;
let db = fakeDb();
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => {
  hook = null; dead = false;
  const d = fakeDb(seed, { jsonPaths: true, postgrestArrays: true, fail: (t, op, q) => (dead ? { message: 'server stopped' } : hook?.(t, op, q) ?? null) });
  const rpc = d.client.rpc;
  (d.client as { rpc: typeof rpc }).rpc = async (fn: string, args?: Record<string, any>) => (dead ? { data: null, error: { message: 'server stopped' } } : rpc(fn, args)) as never;
  return d;
};
/** The server stops right after the draw's first `matches` insert lands: nothing after it is written. */
const stopAfterFirstGamesWrite = () => { hook = (t, op) => { if (t === 'matches' && op === 'insert') { hook = null; dead = true; } return null; }; };
/** Every `matches` insert fails (the write refused). */
const gamesWriteFails = () => { hook = (t, op) => (t === 'matches' && op === 'insert' ? { message: 'write failed', code: '57014' } : null); };
const restart = () => { dead = false; hook = null; };

let mockSlug = 'cricket';
const mockNotice = jest.fn();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: (...a: unknown[]) => mockNotice(...a), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), swissDeskPeople: jest.fn(async () => []), tournamentOrganiserIds: jest.fn(async () => ['org']) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => mockSlug) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { seedPlayoffs, generateFixtures, maybeSeedKnockout, sweepStalledDraws, swissAfterResult } from '../controllers/tournaments.controller';

const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const tour = () => db.t('tournaments')[0]!;
const settle = () => new Promise((r) => setTimeout(r, 0));
beforeEach(() => { hook = null; dead = false; mockNotice.mockReset(); jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

const SPORTS = ['cricket', 'football', 'hockey', 'basketball', 'volleyball', 'badminton', 'tennis', 'tabletennis', 'pickleball', 'chess', 'carrom'];
/** A Swiss (and so its knockout) is for chess and carrom, and team events of ties in these four. */
const SWISS_SPORTS = ['chess', 'carrom', 'badminton', 'tennis', 'tabletennis', 'pickleball'];

/* ---- a draw asked for (generateFixtures): knockout, double elimination, groups → knockout (single / double) ---- */
const G = '11111111-1111-4111-8111-111111111111';
const drawSeed = (format: string, n: number, settings: Record<string, unknown> | null, more: Record<string, unknown> = {}) => mkDb({
  tournaments: [{ id: G, name: 'Cup', format, sport_id: 's', created_by: 'org', status: 'upcoming', fixtures_generated: false, is_parent: false, parent_id: null, entry_kind: 'team', settings, match_rules: null,
    start_date: '2027-01-10', end_date: '2027-01-30', daily_start_time: '09:00', daily_end_time: '21:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 4, ground_names: null, venue: null, city_id: null,
    num_groups: 2, group_size: 4, qualifiers_per_group: 2, updated_at: new Date().toISOString(), ...more }],
  tournament_entries: Array.from({ length: n }, (_, i) => `T${i + 1}`).map((t, i) => ({ id: `e${t}`, tournament_id: G, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', group_label: null, club: null, team: { id: t, name: t } })),
  matches: [], tournament_days: [], team_members: [], tournament_organisers: [], tournament_changes: [],
});
const generate = async () => { const r = res(); await generateFixtures({ userId: 'org', params: { id: G }, body: {}, query: {} } as any, r); await settle(); return r; };
const DRAWS: Array<[string, () => ReturnType<typeof mkDb>]> = [
  ['knockout (5 in an 8 draw, third place)', () => drawSeed('knockout', 5, { v: 1, thirdPlace: true })],
  ['double elimination (5)', () => drawSeed('knockout', 5, { v: 1, doubleElim: true })],
  ['groups → knockout (2 × 4)', () => drawSeed('groups_knockout', 8, null)],
  ['groups → double elimination (2 × 4)', () => drawSeed('groups_knockout', 8, { v: 1, doubleElim: true })],
];
/** The games a draw writes when nothing goes wrong (the same seed, its own fresh db). */
const wholeDraw = async (seed: () => ReturnType<typeof mkDb>) => { db = seed(); const r = await generate(); expect(r.statusCode).toBe(200); return db.t('matches').length; };
const byesWaiting = () => db.t('matches').filter((m) => m.status === 'scheduled' && m.round === 1 && !m.group_label && !m.bracket && ((!m.team_a_id && m.team_a_name === 'BYE' && m.team_b_id) || (!m.team_b_id && m.team_b_name === 'BYE' && m.team_a_id)));

describe.each(SPORTS)('%s · a draw asked for', (sport) => {
  beforeEach(() => { mockSlug = sport; });

  test.each(DRAWS)('%s: the games write fails — 503 DRAW_NOT_SAVED, nothing kept, the claim released; the retry draws it whole', async (_name, seed) => {
    const whole = await wholeDraw(seed);
    db = seed();
    gamesWriteFails();
    const r = await generate();
    expect([r.statusCode, r.body.code]).toEqual([503, 'DRAW_NOT_SAVED']);
    expect(r.body.error).toBe('The draw wasn’t saved, so nothing changed. Try again.');
    expect(db.t('matches')).toHaveLength(0);
    expect(tour().fixtures_generated).toBe(false);
    hook = null;
    const again = await generate();
    expect(again.statusCode).toBe(200);
    expect(db.t('matches')).toHaveLength(whole);
  });

  test.each(DRAWS.slice(0, 2))('%s: a bye\'s write fails after the games are saved — they are taken back out, 503 DRAW_NOT_SAVED; the retry draws it whole', async (_name, seed) => {
    const whole = await wholeDraw(seed);
    db = seed();
    hook = (t, op) => (t === 'matches' && op === 'update' ? { message: 'write failed' } : null);
    const r = await generate();
    expect([r.statusCode, r.body.code]).toEqual([503, 'DRAW_NOT_SAVED']);
    expect(db.t('matches')).toHaveLength(0);
    expect(tour().fixtures_generated).toBe(false);
    hook = null;
    expect((await generate()).statusCode).toBe(200);
    expect(db.t('matches')).toHaveLength(whole);
    expect(byesWaiting()).toHaveLength(0);
  });

  test.each(DRAWS)('%s: the server stops after the first games write — the whole draw or none, and the sweep moves its byes on', async (_name, seed) => {
    const whole = await wholeDraw(seed);
    db = seed();
    stopAfterFirstGamesWrite();
    await generate();
    expect([0, whole]).toContain(db.t('matches').length); // never part of a draw
    expect(db.t('matches')).toHaveLength(whole); // one statement: it landed whole
    restart();
    await sweepStalledDraws();
    expect(byesWaiting()).toHaveLength(0);
  });
});

/* ---- a groups → knockout's seeding (a draw made on its own by the last group result) ---- */
const gm = (id: string, label: string, a: string, b: string) => ({ id, tournament_id: 'K', round: 0, group_label: label, team_a_id: a, team_b_id: b, winner_team_id: a, status: 'completed', voided_at: null, score_summary: { A: { score: 2 }, B: { score: 0 } }, overs: null, bracket: null });
const slot = (id: string, no: number, a: string, b: string) => ({ id, tournament_id: 'K', round: 1, match_no: no, group_label: null, bracket: null, team_a_id: null, team_b_id: null, team_a_name: a, team_b_name: b, status: 'scheduled', voided_at: null });
const seedKo = () => mkDb({
  tournaments: [{ id: 'K', name: 'Groups', format: 'groups_knockout', sport_id: 's', created_by: 'org', status: 'live', fixtures_generated: true, settings: null, tiebreaker_rules: [], num_groups: 2, group_size: 2, qualifiers_per_group: 2 }],
  tournament_entries: [['A', 'a1'], ['A', 'a2'], ['B', 'b1'], ['B', 'b2']].map(([l, t]) => ({ id: `e${t}`, tournament_id: 'K', team_id: t, group_label: l, club: null, status: 'approved', team: { id: t, name: t } })),
  matches: [gm('g1', 'A', 'a1', 'a2'), gm('g2', 'B', 'b1', 'b2'), slot('k1', 0, 'Winner A', 'Runner-up B'), slot('k2', 1, 'Winner B', 'Runner-up A')],
  team_members: [], tournament_organisers: [], tournament_changes: [],
});
const seededTeams = () => db.t('matches').filter((m) => m.round === 1).flatMap((m) => [m.team_a_id, m.team_b_id]).filter(Boolean).sort();

describe.each(SPORTS)('%s · groups → knockout seeding', (sport) => {
  beforeEach(() => { mockSlug = sport; });

  test('a slot write fails: nothing seeded, the organisers told "The knockout wasn’t drawn"', async () => {
    db = seedKo();
    let n = 0; hook = (t, op) => (t === 'matches' && op === 'update' && ++n === 2 ? { message: 'write failed' } : null);
    await expect(maybeSeedKnockout('K')).rejects.toThrow(/wasn’t seeded/);
    expect(seededTeams()).toEqual([]);
    expect(mockNotice).toHaveBeenCalledWith('', expect.objectContaining({ userId: 'org', title: 'The knockout wasn’t drawn', body: expect.stringContaining('drawn again automatically within the hour') }));
  });

  test('the server stops after the first slot: the sweep seeds the rest (every team in, as planned)', async () => {
    db = seedKo();
    hook = (t, op) => { if (t === 'matches' && op === 'update') { hook = null; dead = true; } return null; };
    await maybeSeedKnockout('K').catch(() => undefined);
    await settle();
    expect(seededTeams()).toHaveLength(2); // part-seeded
    restart();
    await sweepStalledDraws();
    expect(seededTeams()).toEqual(['a1', 'a2', 'b1', 'b2']);
  });
});

/* ---- a league's IPL play-offs (cricket's are live; any league / round robin may have them) ---- */
const TEAMS = ['T1', 'T2', 'T3', 'T4'];
const lg = (id: string, a: string, b: string, round: number) => ({ id, tournament_id: 'L', team_a_id: a, team_b_id: b, winner_team_id: a, status: 'completed', voided_at: null, bracket: null, group_label: null, round, match_no: 0, overs: null, scheduled_at: '2026-12-01T10:00:00Z', score_summary: {} });
const league = () => mkDb({
  tournaments: [{ id: 'L', name: 'League', format: 'league', sport_id: 's', created_by: 'org', status: 'live', fixtures_generated: true, settings: { v: 1, playoffs: { kind: 'ipl' } }, tiebreaker_rules: [], match_rules: null, entry_kind: 'team' }],
  tournament_entries: TEAMS.map((t, i) => ({ id: `e${t}`, tournament_id: 'L', team_id: t, seed: i + 1, status: 'approved', team: { id: t, name: t } })),
  matches: [lg('g1', 'T1', 'T2', 1), lg('g2', 'T1', 'T3', 2), lg('g3', 'T1', 'T4', 3), lg('g4', 'T2', 'T3', 4), lg('g5', 'T2', 'T4', 5), lg('g6', 'T3', 'T4', 6)],
  team_members: [], tournament_organisers: [], tournament_changes: [],
});
const NAMES = { T1: 'T1', T2: 'T2', T3: 'T3', T4: 'T4' };
const koRows = () => db.t('matches').filter((m) => m.bracket === 'ko');

describe.each(SPORTS)('%s · IPL play-offs', (sport) => {
  beforeEach(() => { mockSlug = sport; });

  test('the write fails: not drawn, nothing kept, the organisers told "The play-offs weren’t drawn"; the sweep draws all four', async () => {
    db = league();
    gamesWriteFails();
    await expect(seedPlayoffs('L', TEAMS, NAMES)).rejects.toThrow('write failed');
    expect(koRows()).toHaveLength(0);
    expect(tour().settings.playoffs.drawn).toBeUndefined();
    expect(mockNotice).toHaveBeenCalledWith('', expect.objectContaining({ userId: 'org', title: 'The play-offs weren’t drawn', body: expect.stringContaining('They are drawn again automatically within the hour') }));
    restart();
    await sweepStalledDraws();
    expect(koRows()).toHaveLength(4);
    expect(tour().settings.playoffs.drawn).toBe(true);
  });

  test('the server stops after the first play-off write: all four or none, never part', async () => {
    db = league();
    stopAfterFirstGamesWrite();
    await seedPlayoffs('L', TEAMS, NAMES).catch(() => undefined);
    await settle();
    expect([0, 4]).toContain(koRows().length);
    expect(koRows()).toHaveLength(4);
  });
});

/* ---- a Swiss's knockout, and a Swiss round claimed without its games ---- */
const P = (i: number) => `00000000-0000-4000-8000-${String(900 + i).padStart(12, '0')}`;
const sw = (id: string, round: number, a: number, b: number, w: number) => ({ id, tournament_id: 'W', round, match_no: Number(id.slice(1)), bracket: null, voided_at: null, status: 'completed', scheduled_at: '2026-11-01T10:00:00Z', overs: null,
  team_a_id: P(a), team_b_id: P(b), winner_team_id: P(w), team_a_name: `P${a}`, team_b_name: `P${b}`, score_summary: { A: { score: w === a ? 1 : 0 }, B: { score: w === b ? 1 : 0 } } });
const swiss = (swissSettings: Record<string, unknown>, games: ReturnType<typeof sw>[], players = 4) => mkDb({
  tournaments: [{ id: 'W', name: 'Swiss', format: 'swiss', sport_id: 's', created_by: 'org', status: 'live', fixtures_generated: true, settings: { swiss: { tpn: Array.from({ length: players }, (_, i) => P(i + 1)), ...swissSettings } }, tiebreaker_rules: [], match_rules: null, entry_kind: 'singles', start_date: '2026-11-01' }],
  tournament_entries: Array.from({ length: players }, (_, i) => i + 1).map((i) => ({ id: `e${i}`, tournament_id: 'W', team_id: P(i), status: 'approved', seed: i, entered_at: null, club: null, team: { id: P(i), name: `P${i}` } })),
  matches: games, team_members: [], tournament_organisers: [], tournament_changes: [], tournament_days: [],
});
const PLAYED_2 = [sw('s1', 1, 1, 3, 1), sw('s2', 1, 2, 4, 2), sw('s3', 2, 1, 2, 1), sw('s4', 2, 3, 4, 3)];

describe.each(SWISS_SPORTS)('%s · a Swiss', (sport) => {
  beforeEach(() => { mockSlug = sport; });

  test('its knockout write fails: not marked drawn, nothing kept, the organisers told; the sweep draws it', async () => {
    db = swiss({ rounds: 2, paired: 2, knockout: 4 }, PLAYED_2);
    gamesWriteFails();
    await expect(swissAfterResult('W')).rejects.toThrow();
    expect(koRows()).toHaveLength(0);
    expect(tour().settings.swiss.koDrawn).toBeUndefined();
    expect(mockNotice).toHaveBeenCalledWith('', expect.objectContaining({ title: 'The knockout wasn’t drawn' }));
    restart();
    await sweepStalledDraws();
    expect(koRows()).toHaveLength(3);
  });

  test('the server stops after the knockout\'s first write: the whole knockout or none', async () => {
    db = swiss({ rounds: 2, paired: 2, knockout: 4 }, PLAYED_2);
    stopAfterFirstGamesWrite();
    await swissAfterResult('W').catch(() => undefined);
    await settle();
    expect([0, 3]).toContain(koRows().length);
    expect(koRows()).toHaveLength(3);
  });

  test('a round claimed ("paired") whose games were never written: the sweep puts it back and pairs THAT round (never skipped)', async () => {
    db = swiss({ rounds: 3, paired: 2 }, PLAYED_2.slice(0, 2));
    await sweepStalledDraws();
    expect(db.t('matches').filter((m) => m.round === 2 && !m.bracket)).toHaveLength(2);
    expect(db.t('matches').filter((m) => m.round === 3)).toHaveLength(0);
    expect(tour().settings.swiss.paired).toBe(2);
  });

  test('the sweep\'s count of the round\'s games fails: the round is NOT put back (a failed read is not "no games")', async () => {
    db = swiss({ rounds: 3, paired: 2 }, PLAYED_2);
    hook = (t, op, q) => (t === 'matches' && op === 'select' && q?.cols === 'id' ? { message: 'read failed' } : null); // the count only (the byes' read before it works)
    await sweepStalledDraws().catch(() => undefined);
    expect(tour().settings.swiss.paired).toBe(2);
  });
});

/* ---- a box league's next round (badminton, tennis, table tennis, pickleball, …: every sport may run one) ---- */
const bg = (k: string, round: number, box: string, a: string, b: string, w: string) => ({ id: k, tournament_id: 'X', round, group_label: box, team_a_id: a, team_b_id: b, winner_team_id: w, status: 'completed', voided_at: null, score_summary: { team_a_score: w === a ? 2 : 0, team_b_score: w === b ? 2 : 0 }, overs: null });
const SIX = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
const ROUND1 = [bg('m1', 1, '1', 'S1', 'S2', 'S1'), bg('m2', 1, '1', 'S1', 'S3', 'S1'), bg('m3', 1, '1', 'S2', 'S3', 'S2'), bg('m4', 1, '2', 'S4', 'S5', 'S4'), bg('m5', 1, '2', 'S4', 'S6', 'S4'), bg('m6', 1, '2', 'S5', 'S6', 'S5')];
const boxSeed = (round: number, games: ReturnType<typeof bg>[]) => mkDb({
  tournaments: [{ id: 'X', name: 'Box', format: 'box', status: 'live', fixtures_generated: true, created_by: 'org', sport_id: 's', settings: { v: 1, box: { round, up: 1, down: 1, size: 3 } }, tiebreaker_rules: [], entry_kind: 'singles', start_date: '2027-01-10' }],
  tournament_entries: SIX.map((t, i) => ({ id: `e${t}`, tournament_id: 'X', team_id: t, group_label: i < 3 ? '1' : '2', seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', team: { name: t } })),
  matches: games, team_members: [], tournament_days: [], tournament_organisers: [], tournament_changes: [],
});
const boxOf = (t: string) => db.t('tournament_entries').find((e) => e.team_id === t)!.group_label;

describe.each(SPORTS)('%s · a box league round', (sport) => {
  beforeEach(() => { mockSlug = sport; });

  test('round 2 claimed with no games written: the sweep puts it back (the next tap starts it)', async () => {
    db = boxSeed(2, ROUND1);
    await sweepStalledDraws();
    expect(tour().settings.box.round).toBe(1);
  });

  test('round 2\'s games written but the boxes not moved: the sweep moves each player to the box they play in', async () => {
    db = boxSeed(2, [...ROUND1, bg('n1', 2, '1', 'S1', 'S4', 'S1'), bg('n2', 2, '2', 'S3', 'S5', 'S3')]);
    await sweepStalledDraws();
    expect([boxOf('S4'), boxOf('S3')]).toEqual(['1', '2']);
    expect(tour().settings.box.round).toBe(2);
  });

  test('the sweep\'s count of round 2\'s games fails: the round is NOT put back (a failed read is not "no games")', async () => {
    db = boxSeed(2, [...ROUND1, bg('n1', 2, '1', 'S1', 'S4', 'S1'), bg('n2', 2, '2', 'S3', 'S5', 'S3')]);
    hook = (t, op, q) => (t === 'matches' && op === 'select' && q?.cols === 'id' ? { message: 'read failed' } : null); // the count only
    await sweepStalledDraws().catch(() => undefined);
    expect(tour().settings.box.round).toBe(2);
  });
});
