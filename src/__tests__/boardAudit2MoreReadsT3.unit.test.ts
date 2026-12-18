/**
 * Board audit round 2 · the hourly sweep, the crown, walkovers, knockout seeding / re-filling, the ladder, box rounds,
 * late teams and the category gate: a failed read stops the step (nothing written), never reads as "nothing there".
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), swissDeskPeople: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's-fb', slug: 'football', is_active: true })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'football') }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { sweepStalledDraws, categoryRefusalFor, fitLateTeam, championOf, crownLeagueChampion, walkoverOnWithdraw, maybeSeedKnockout, knockoutChangeFor, applyKnockoutChange, ladderAfterResult, nextBoxRound } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';

const id = (n: number) => `e7e7e7e7-e7e7-4e7e-8e7e-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const A = id(10); const B = id(11); const C = id(12); const D = id(13); const LATE = id(50);
const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
/** Fail the n-th (1-based) select of `table` matching `when`; every other request runs. */
const failNth = (table: string, when: (q: Q) => boolean = () => true, n = 1) => {
  let seen = 0;
  return { jsonPaths: true, fail: (t: string, op: string, q: Q) => (t === table && op === 'select' && when(q) && ++seen === n ? boom : null) };
};
const cols = (c: string) => (q: Q) => q.cols === c;
const writes = () => db.log.filter((l) => l.op !== 'select');
const tour = (o: object = {}) => ({ id: T, name: 'Cup', format: 'league', status: 'live', created_by: ORG, parent_id: null, is_parent: false, sport_id: 's-fb', settings: { v: 1 }, tiebreaker_rules: [], champion_team_id: null, match_rules: null, entry_kind: 'team', fixtures_generated: true, ...o });
const m = (n: number, a: string | null, b: string | null, o: object = {}) => ({ id: id(100 + n), tournament_id: T, team_a_id: a, team_b_id: b, team_a_name: a ?? 'TBD', team_b_name: b ?? 'TBD', status: 'completed', winner_team_id: a, score_summary: { A: { score: 2 }, B: { score: 0 } }, round: 1, match_no: n, group_label: null, bracket: null, voided_at: null, next_match_id: null, next_slot: null, overs: null, ...o });
const entries = (ids: string[], group: (i: number) => string | null = () => null) => ids.map((t, i) => ({ id: id(200 + i), tournament_id: T, team_id: t, status: 'approved', seed: i + 1, entered_at: null, club: null, group_label: group(i), team: { id: t, name: t } }));
const world = (o: Record<string, unknown[]>, opts = {}) => fakeDb({ teams: [], team_members: [], tournament_organisers: [], tournament_changes: [], tournament_day_windows: [], tournament_days: [], sports: [{ id: 's-fb', slug: 'football' }], ...o } as never, opts);

beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => undefined); jest.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

describe('the hourly sweep: a failed count retries and writes nothing', () => {
  const idCount = cols('id');

  test('a Swiss knockout marked drawn: a failed count never clears the mark (tournaments.controller.ts:90)', async () => {
    db = world({ tournaments: [tour({ format: 'swiss', settings: { v: 1, swiss: { rounds: 1, paired: 1, knockout: 4, koDrawn: true } } })], tournament_entries: entries([A, B, C, D]),
      matches: [m(1, A, B), m(2, C, D), m(3, A, C, { bracket: 'ko', status: 'scheduled', winner_team_id: null, score_summary: {} })] }, failNth('matches', idCount));
    expect(await sweepStalledDraws()).toEqual({ retried: 0 });
    expect(db.t('tournaments')[0]!.settings.swiss.koDrawn).toBe(true);
    expect(writes()).toEqual([]);
  });

  /** The fake database has no `not in (…)`; the sweep's "group games still open" count needs it. */
  const withNotIn = (d: ReturnType<typeof fakeDb>) => {
    const from = d.client.from;
    d.client.from = (name: string) => {
      const b = from(name);
      const not = b.not;
      b.not = (c: string, op: string, v: string) => (op === 'in' ? b.or(`${c}.in.(${['scheduled', 'live'].join(',')})`) : not(c, op, v));
      return b;
    };
    return d;
  };
  const groups = (opts = {}) => withNotIn(world({ tournaments: [tour({ format: 'groups_knockout', num_groups: 2, group_size: 2, qualifiers_per_group: 1 })], tournament_entries: entries([A, B, C, D], (i) => (i < 2 ? 'A' : 'B')),
    matches: [m(1, A, B, { round: 0, group_label: 'A' }), m(2, C, D, { round: 0, group_label: 'B' }), m(3, null, null, { status: 'scheduled', winner_team_id: null, score_summary: {} })] }, opts));
  const final = () => db.t('matches').find((x) => x.id === id(103))!;

  test('control: the sweep seeds a knockout left empty', async () => {
    db = groups();
    expect(await sweepStalledDraws()).toEqual({ retried: 1 });
    expect([final().team_a_id, final().team_b_id].sort()).toEqual([A, C]);
  });
  test.each([
    ['open group games (tournaments.controller.ts:107)', 1],
    ['seeded first-round slots (tournaments.controller.ts:110)', 2],
  ])('a failed count of %s seeds nothing', async (_n, nth) => {
    db = groups(failNth('matches', idCount, nth));
    expect(await sweepStalledDraws()).toEqual({ retried: 0 });
    expect([final().team_a_id, final().team_b_id]).toEqual([null, null]);
    expect(writes()).toEqual([]);
  });

  test('play-offs marked drawn: a failed count never clears the mark (tournaments.controller.ts:117)', async () => {
    db = world({ tournaments: [tour({ settings: { v: 1, playoffs: { kind: 'ipl', drawn: true } } })], tournament_entries: entries([A, B, C, D]),
      matches: [m(1, A, B), m(2, C, D), m(3, A, C, { bracket: 'ko', status: 'scheduled', winner_team_id: null, score_summary: {} })] }, failNth('matches', idCount));
    expect(await sweepStalledDraws()).toEqual({ retried: 0 });
    expect(db.t('tournaments')[0]!.settings.playoffs.drawn).toBe(true);
    expect(writes()).toEqual([]);
  });
});

describe('the crown', () => {
  test('championOf: a failed tournament read is never "no champion" (tournaments.controller.ts:4487)', async () => {
    const seed = (opts = {}) => world({ tournaments: [tour({ format: 'ladder' })], tournament_entries: entries([A, B]), matches: [] }, opts);
    db = seed();
    expect((await championOf(T))?.id).toBe(A);
    db = seed(failNth('tournaments', cols('format, tiebreaker_rules, sport_id, settings')));
    await expect(championOf(T)).rejects.toThrow(ReadFailed);
  });

  test('crownLeagueChampion: a failed rules read crowns nobody (tournaments.controller.ts:4632)', async () => {
    db = world({ tournaments: [tour()], tournament_entries: entries([A, B]), matches: [m(1, A, B)] }, failNth('tournaments', cols('tiebreaker_rules, sport_id, settings, format')));
    await expect(crownLeagueChampion(T)).rejects.toThrow(ReadFailed);
    expect(db.t('tournaments')[0]!.champion_team_id).toBeNull();
    expect(db.t('tournaments')[0]!.status).toBe('live');
  });
});

test('walkoverOnWithdraw: a failed read of the opponent’s entry gives no walkover (tournaments.controller.ts:5487)', async () => {
  db = world({ tournaments: [tour()], tournament_entries: [{ id: 'a', tournament_id: T, team_id: A, status: 'withdrawn' }, { id: 'b', tournament_id: T, team_id: B, status: 'withdrawn' }],
    matches: [m(1, A, B, { status: 'scheduled', winner_team_id: null, score_summary: {}, sport_id: 's-fb', rules: null })] }, failNth('tournament_entries', cols('status')));
  await expect(walkoverOnWithdraw(T, A)).rejects.toThrow(ReadFailed);
  expect(db.t('matches')[0]).toMatchObject({ status: 'scheduled', winner_team_id: null });
  expect(writes()).toEqual([]);
});

describe('the knockout from the groups', () => {
  test('maybeSeedKnockout: a failed rules read seeds nothing (tournaments.controller.ts:5603)', async () => {
    db = world({ tournaments: [tour({ format: 'groups_knockout', num_groups: 2, group_size: 2, qualifiers_per_group: 1 })], tournament_entries: entries([A, B, C, D], (i) => (i < 2 ? 'A' : 'B')),
      matches: [m(1, A, B, { round: 0, group_label: 'A' }), m(2, C, D, { round: 0, group_label: 'B' }), m(3, null, null, { status: 'scheduled', winner_team_id: null, score_summary: {} })] },
      failNth('tournaments', cols('tiebreaker_rules, sport_id, settings')));
    await expect(maybeSeedKnockout(T)).rejects.toThrow(ReadFailed);
    expect([db.t('matches')[2]!.team_a_id, db.t('matches')[2]!.team_b_id]).toEqual([null, null]);
    expect(writes()).toEqual([]);
  });

  test('knockoutChangeFor: a failed next-round read is never "not started" (tournaments.controller.ts:5759)', async () => {
    const seed = (opts = {}) => world({ tournaments: [tour({ format: 'groups_knockout', qualifiers_per_group: 1 })], tournament_entries: entries([A, B, C, D], (i) => (i < 2 ? 'A' : 'B')),
      matches: [m(1, A, B, { round: 0, group_label: 'A' }), m(2, C, D, { round: 0, group_label: 'B' }),
        m(3, A, null, { status: 'scheduled', winner_team_id: null, score_summary: {}, next_match_id: id(104), next_slot: 'A' }),
        m(4, A, null, { round: 2, status: 'live', winner_team_id: null, score_summary: {} })] }, opts);
    const flip = () => new Map([[id(101), { winner_team_id: B, score_summary: { A: { score: 0 }, B: { score: 2 } } }]]);
    db = seed();
    expect((await knockoutChangeFor(T, flip())).refusal).toMatch(/has started/);
    db = seed(failNth('matches', cols('status, voided_at')));
    await expect(knockoutChangeFor(T, flip())).rejects.toThrow(ReadFailed);
  });

  test('applyKnockoutChange: a failed match read is never "no such match, skip" (tournaments.controller.ts:5775)', async () => {
    db = world({ tournaments: [tour({ format: 'groups_knockout' })], matches: [m(3, A, C, { status: 'scheduled', winner_team_id: null, score_summary: {} })] },
      failNth('matches', (q) => !!q.cols?.startsWith('id, team_a_id, team_b_id')));
    await expect(applyKnockoutChange(T, { plan: [{ id: id(103), a: { id: B, name: 'B' }, b: { id: C, name: 'C' } }], changed: [id(103)] })).rejects.toThrow(ReadFailed);
    expect(db.t('matches')[0]!.team_a_id).toBe(A);
    expect(writes()).toEqual([]);
  });
});

describe('the ladder', () => {
  const lm = { id: 'ec', tournament_id: 'L', team_a_id: 'E', team_b_id: 'C', winner_team_id: 'E' };
  const seed = (ss: object, opts = {}) => fakeDb({
    tournaments: [{ id: 'L', format: 'ladder', status: 'live', settings: { ladder: { move: 'swap' } } }],
    tournament_entries: ['A', 'B', 'C', 'D', 'E'].map((x, i) => ({ id: `e${x}`, tournament_id: 'L', team_id: x, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', team: { name: x } })),
    matches: [{ ...lm, status: 'completed', voided_at: null, score_summary: ss }],
  }, opts);
  const seeds = () => db.t('tournament_entries').map((e) => e.seed);
  const moved = { result: 'E won', ladder_move: { before: ['A', 'B', 'C', 'D', 'E'], after: ['A', 'B', 'E', 'D', 'C'], at: '2026-12-01T00:00:00Z' } };
  const untouched = (ss: object) => { expect(seeds()).toEqual([1, 2, 3, 4, 5]); expect(db.t('matches')[0]!.score_summary).toEqual(ss); expect(writes()).toEqual([]); };

  test('a failed "already moved?" read never moves it a second time (tournaments.controller.ts:6589)', async () => {
    db = seed(moved, failNth('matches', cols('score_summary')));
    await expect(ladderAfterResult(lm)).rejects.toThrow(ReadFailed);
    untouched(moved);
  });
  test('a failed rule read never moves it by the default rule (tournaments.controller.ts:6593)', async () => {
    db = seed({ result: 'E won' }, failNth('tournaments', cols('settings')));
    await expect(ladderAfterResult(lm)).rejects.toThrow(ReadFailed);
    untouched({ result: 'E won' });
  });
  test('a failed read while recording never writes the move over the score (tournaments.controller.ts:6616)', async () => {
    db = seed({ result: 'E won' }, failNth('matches', cols('score_summary'), 2));
    await expect(ladderAfterResult(lm)).rejects.toThrow(ReadFailed);
    untouched({ result: 'E won' });
  });
  test('a replay with a failed rule read changes nothing (tournaments.controller.ts:6624)', async () => {
    db = seed(moved, failNth('tournaments', cols('settings')));
    await expect(ladderAfterResult(lm)).rejects.toThrow(ReadFailed);
    untouched(moved);
  });
});

test('nextBoxRound: a failed open-games count never starts the next round (tournaments.controller.ts:6841)', async () => {
  db = world({ tournaments: [tour({ format: 'box', settings: { v: 1, box: { round: 1, size: 4, up: 1, down: 1 } } })], tournament_entries: entries([A, B], () => '1'),
    matches: [m(1, A, B, { status: 'scheduled', winner_team_id: null, score_summary: {} })] }, failNth('matches', cols('id')));
  const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
  await expect(nextBoxRound({ userId: ORG, params: { id: T }, body: {}, query: {} } as any, r)).rejects.toThrow(ReadFailed);
  expect(db.t('tournaments')[0]!.settings.box.round).toBe(1);
  expect(db.t('matches')).toHaveLength(1);
  expect(writes()).toEqual([]);
});

describe('a late team', () => {
  const seed = (opts = {}) => world({
    tournaments: [tour({ status: 'upcoming', start_date: '2027-01-10', end_date: '2027-01-20', registration_deadline: null, max_teams: null, ground_count: 1, ground_names: ['Pitch 1'], daily_start_time: '10:00:00', daily_end_time: '20:00:00', match_duration_minutes: 60 })],
    teams: [A, B, LATE].map((t) => ({ id: t, name: t, created_by: ORG, kind: 'club', deleted_at: null, sport_id: 's-fb' })),
    team_members: [{ team_id: A, user_id: 'u1' }, { team_id: B, user_id: 'u2' }, { team_id: LATE, user_id: 'u3' }],
    users: [{ id: 'u1', name: 'One' }, { id: 'u3', name: 'Three' }],
    tournament_entries: entries([A, B]),
    matches: [m(1, A, B, { status: 'scheduled', winner_team_id: null, score_summary: {}, scheduled_at: '2027-01-11T04:30:00.000Z', ground_label: 'Pitch 1' })],
  }, opts);
  const shared = () => db.t('team_members').push({ team_id: LATE, user_id: 'u1' });
  const nothingAdded = () => { expect(db.t('matches')).toHaveLength(1); expect(db.t('tournament_entries')).toHaveLength(2); expect(writes()).toEqual([]); };

  test('control: a player on two teams is refused', async () => {
    db = seed(); shared();
    expect((await fitLateTeam(T, LATE, ORG)).body.code).toBe('ROSTER_OVERLAP');
  });
  test('a failed read of the team’s players adds nothing (tournaments.controller.ts:1084)', async () => {
    db = seed(failNth('team_members', cols('user_id'))); shared();
    await expect(fitLateTeam(T, LATE, ORG)).rejects.toThrow(ReadFailed);
    nothingAdded();
  });
  test('a failed read of the other teams’ players is never "no overlap" (tournaments.controller.ts:1103)', async () => {
    db = seed(failNth('team_members', (q) => q.cols === 'team_id, user_id')); shared();
    await expect(fitLateTeam(T, LATE, ORG)).rejects.toThrow(ReadFailed);
    nothingAdded();
  });
  test('a failed read of the entries never fits the team against nobody (tournaments.controller.ts:1674)', async () => {
    db = seed(failNth('tournament_entries', cols('team_id, group_label, seed')));
    await expect(fitLateTeam(T, LATE, ORG)).rejects.toThrow(ReadFailed);
    nothingAdded();
  });
});

test('categoryRefusalFor: a failed roster read is never "the team fits" (tournaments.controller.ts:1178)', async () => {
  const seed = (opts = {}) => world({ team_members: [{ team_id: A, user_id: 'w' }], users: [{ id: 'w', name: 'Wina', gender: 'female', dob: '1995-01-01' }] }, opts);
  const t = { id: T, sport_id: 's-fb', start_date: '2027-01-10' } as never;
  db = seed();
  expect((await categoryRefusalFor({ gender: 'men' } as never, A, t)).why).toMatch(/Wina/); // integration: p5-sec3's { why, confirm, pair }
  db = seed(failNth('team_members', cols('user_id')));
  await expect(categoryRefusalFor({ gender: 'men' } as never, A, t)).rejects.toThrow(ReadFailed);
});
