/**
 * Board audit round 2 · organiser handlers: a failed gate read is a 5xx (or ReadFailed to the error handler) and the
 * guarded write does not happen.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
let mockSlug = 'football';
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), canManageTournament: jest.fn(async () => true) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's', slug: mockSlug, is_active: true })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => mockSlug) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { replaceWithdrawnTeam, updateTournament, updateFixtures, generateFixtures, addLuckyLoser } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';

const uid = (n: number) => `00000000-0000-4000-8000-${String(800 + n).padStart(12, '0')}`;
const [T, W, X, Y, R, ORG, P, E2, F, NEXT, Q, U1, U2] = Array.from({ length: 13 }, (_, i) => uid(i + 1));
const boom = { message: 'boom' };
type Sel = { cols: string | null; ins: string[] };
const failWhen = (table: string, when: (q: Sel) => boolean) => ({ jsonPaths: true, fail: (t: string, op: string, q: Sel) => (t === table && op === 'select' && when(q) ? boom : null) });
const cols = (c: string) => (q: Sel) => q.cols === c;
const writes = () => db.log.filter((l) => l.op !== 'select');
/** The handler's answer; a ReadFailed it lets through is what the error handler answers 503. */
// integration/next (board + p5-sec2 SEC-W-8): a replacement team the organiser doesn't run is replaced when its captain accepts —
// the take-over below is that accepted replay (req.internal.acceptedInvite; no request body can set it)
const run = async (fn: any, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  try { await fn({ userId: ORG, params, body, query: {}, headers: {}, header: () => undefined, ...(fn === replaceWithdrawnTeam ? { internal: { acceptedInvite: true } } : {}) } as any, r); } catch (e) {
    if (!(e instanceof ReadFailed)) throw e;
    r.statusCode = e.status; r.body = { code: e.code };
  }
  return r;
};
const tour = (o: object = {}) => ({ id: T, name: 'Cup', format: 'league', status: 'live', created_by: ORG, parent_id: null, is_parent: false, sport_id: 's', settings: { v: 1 }, tiebreaker_rules: [], match_rules: null, entry_kind: 'team', max_teams: 8, fixtures_generated: true, ...o });

beforeEach(() => { mockSlug = 'football'; jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

describe('replacing a withdrawn team', () => {
  const fx = (n: string, a: string, b: string | null, o: object = {}) => ({ id: n, tournament_id: T, team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b, status: 'abandoned', winner_team_id: b, score_summary: { walkover: true, withdrawal: true }, result_type: 'walkover', round: 1, group_label: null, bracket: null, voided_at: null, ...o });
  const seed = (format: string, matches: object[], opts = {}) => fakeDb({
    tournaments: [tour({ format })], teams: [W, X, Y, R].map((t) => ({ id: t, name: t, sport_id: 's', kind: 'club', deleted_at: null })),
    tournament_entries: [W, X, Y].map((t, i) => ({ id: `e${i}`, tournament_id: T, team_id: t, status: t === W ? 'withdrawn' : 'approved', seed: i + 1, group_label: format === 'league' ? null : 'A', team: { name: t } })),
    matches: matches as never, team_members: [], tournament_changes: [],
  }, opts);
  const notReplaced = () => { expect(db.t('matches').map((x) => x.team_a_id)[0]).toBe(W); expect(db.t('tournament_entries').filter((e) => e.team_id === R && e.status === 'approved')).toHaveLength(0); };

  test('groups: a failed knockout read is never "not drawn" (tournaments.controller.ts:1908)', async () => {
    const ms = () => [fx('g', W, X, { group_label: 'A', round: 0 }), fx('k', X, Y, { status: 'scheduled', winner_team_id: null, score_summary: {} })];
    db = seed('groups_knockout', ms()); // control
    expect((await run(replaceWithdrawnTeam, { id: T, entryId: 'e0' }, { team_id: R })).body.code).toBe('KO_DRAWN');
    db = seed('groups_knockout', ms(), failWhen('matches', cols('id, team_a_id, team_b_id')));
    const r = await run(replaceWithdrawnTeam, { id: T, entryId: 'e0' }, { team_id: R });
    expect(r.statusCode).toBeGreaterThanOrEqual(500);
    notReplaced();
    expect(writes()).toEqual([]);
  });

  test('a failed read of the opponent’s entry hands nothing over (tournaments.controller.ts:1962)', async () => {
    db = seed('league', [fx('m1', W, X)], failWhen('tournament_entries', cols('status')));
    const r = await run(replaceWithdrawnTeam, { id: T, entryId: 'e0' }, { team_id: R });
    expect([r.statusCode, r.body.code]).toEqual([503, 'READ_FAILED']);
    notReplaced();
  });

  test('doubles: a failed count of the waiting pair never makes a second entry team (tournaments.controller.ts:1887)', async () => {
    const users = [U1, U2].map((u) => ({ id: u, name: u, username: u, gender: 'male', dob: '1990-01-01', deleted_at: null }));
    db = fakeDb({
      users, tournaments: [tour({ entry_kind: 'doubles' })], teams: [{ id: R, name: 'R', kind: 'entry', sport_id: 's', deleted_at: null }, { id: W, name: 'W', kind: 'entry', sport_id: 's', deleted_at: null }],
      team_members: [{ team_id: R, user_id: U1, role: 'captain' }, { team_id: R, user_id: U2, role: 'vice_captain' }],
      tournament_entries: [{ id: 'e0', tournament_id: T, team_id: W, status: 'withdrawn', seed: 1, group_label: null, team: { name: 'W' } }, { id: 'ew', tournament_id: T, team_id: R, status: 'waitlisted', seed: null }],
      matches: [fx('m1', W, X)], tournament_changes: [], tournament_pair_invites: [],
    }, failWhen('team_members', cols('user_id')));
    const r = await run(replaceWithdrawnTeam, { id: T, entryId: 'e0' }, { user_ids: [U1, U2] });
    expect(r.statusCode).toBeGreaterThanOrEqual(500);
    expect(db.t('teams')).toHaveLength(2);
    expect(writes()).toEqual([]);
  });
});

describe('editing a tournament', () => {
  const seed = (rows: object[], opts = {}) => fakeDb({ tournaments: rows as never, tournament_entries: [{ id: 'e', tournament_id: T, team_id: X, status: 'approved' }], matches: [], teams: [], team_members: [], tournament_organisers: [], tournament_changes: [], tournament_day_windows: [], sports: [{ id: 's', slug: 'badminton' }] }, opts);
  const event = (o: object = {}) => tour({ status: 'upcoming', parent_id: P, event_label: 'MS', entry_kind: 'singles', fixtures_generated: false, format: 'knockout', ...o });
  const parent = { ...tour({ id: P, is_parent: true, name: 'Open', entry_kind: 'team' }), venue: 'Hall' };
  const cases: Array<[string, () => object[], object, string, (q: Sel) => boolean, string]> = [
    ['completing with an event unfinished (tournaments.controller.ts:2760)', () => [tour({ is_parent: true }), tour({ id: E2, parent_id: T, status: 'live' })], { status: 'completed' }, 'tournaments', cols('status'), 'EVENTS_UNFINISHED'],
    ['a shared venue changed on an event (tournaments.controller.ts:2766)', () => [event(), parent], { venue: 'Elsewhere', description: 'x' }, 'tournaments', (q) => !!q.cols?.startsWith('name, '), 'SHARED_WITH_EVENTS'],
    ['a duplicate event name (tournaments.controller.ts:2784)', () => [event(), parent, event({ id: E2, event_label: 'WS' })], { event_label: 'WS' }, 'tournaments', cols('id, event_label'), 'DUPLICATE_EVENT'],
    ['who enters changed with entries in (tournaments.controller.ts:2800)', () => [tour({ status: 'upcoming', entry_kind: 'singles', fixtures_generated: false })], { entry_kind: 'doubles' }, 'tournament_entries', (q) => q.cols === 'id' && q.ins.includes('status'), 'ENTRY_KIND_LOCKED'],
  ];
  test.each(cases)('%s: refused; a failed read is a 5xx and nothing changes', async (_n, rows, body, table, when, code) => {
    mockSlug = 'badminton';
    db = seed(rows()); // control
    expect((await run(updateTournament, { id: T }, body)).body.code).toBe(code);
    db = seed(rows(), failWhen(table, when));
    const before = JSON.stringify(db.t('tournaments'));
    expect((await run(updateTournament, { id: T }, body)).statusCode).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(db.t('tournaments'))).toBe(before);
    expect(writes()).toEqual([]);
  });
});

test('updateFixtures: a failed next-round read never rewrites a result under a started match (tournaments.controller.ts:3786)', async () => {
  const seed = (opts = {}) => fakeDb({
    tournaments: [tour({ format: 'knockout' })], tournament_organisers: [], teams: [], tournament_entries: [], tournament_changes: [], team_members: [], match_participants: [],
    matches: [
      { id: F, tournament_id: T, status: 'completed', team_a_id: X, team_b_id: Y, team_a_name: 'X', team_b_name: 'Y', winner_team_id: X, next_match_id: NEXT, next_slot: 'A', voided_at: null, score_summary: {} },
      { id: NEXT, tournament_id: T, status: 'live', team_a_id: X, team_b_id: R, winner_team_id: null, next_match_id: null, voided_at: null, score_summary: {} },
    ],
  }, opts);
  const body = { updates: [{ fixture_id: F, winner_team_id: Y }] };
  db = seed(failWhen('matches', cols('status')));
  const r = await run(updateFixtures, { id: T }, body);
  expect(r.statusCode).toBeGreaterThanOrEqual(500);
  expect(db.t('matches')[0]!.winner_team_id).toBe(X);
  expect(db.t('matches')[1]!.team_a_id).toBe(X);
});

test('generateFixtures: a failed games count never draws a second bracket (tournaments.controller.ts:6143)', async () => {
  const teams = [W, X, Y, R];
  db = fakeDb({
    tournaments: [tour({ status: 'upcoming', format: 'league', updated_at: '2026-01-01T00:00:00Z', start_date: '2027-01-10', end_date: '2027-01-20', daily_start_time: '09:00', daily_end_time: '21:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 2, ground_names: null, venue: null, city_id: null })],
    tournament_entries: teams.map((t, i) => ({ id: `e${i}`, tournament_id: T, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', group_label: null, club: null, team: { id: t, name: t } })),
    matches: [{ id: 'old', tournament_id: T, team_a_id: W, team_b_id: X, status: 'scheduled', round: 1 }], tournament_days: [], tournament_day_windows: [], teams: [], team_members: [], tournament_organisers: [], tournament_changes: [],
  }, failWhen('matches', (q) => q.cols === 'id' && !q.ins.length && !db.log.some((l) => l.op === 'insert')));
  const r = await run(generateFixtures, { id: T });
  expect(r.statusCode).toBeGreaterThanOrEqual(500);
  expect(db.t('matches').map((x) => x.id)).toEqual(['old']);
  expect(db.t('tournaments')[0]!.fixtures_generated).toBe(true);
});

test('addLuckyLoser: a failed approved count never puts a team into a full draw (tournaments.controller.ts:6532)', async () => {
  const seed = (opts = {}) => fakeDb({
    tournaments: [tour({ parent_id: P, status: 'upcoming', format: 'knockout', max_teams: 1, fixtures_generated: false }), tour({ id: Q, parent_id: P, format: 'knockout', settings: { v: 1, qualifying: { into: T, rounds: 1 } } })],
    tournament_entries: [{ id: 'e', tournament_id: T, team_id: W, status: 'approved' }],
    matches: [{ id: 'q1', tournament_id: Q, team_a_id: X, team_b_id: Y, team_a_name: 'X', team_b_name: 'Y', winner_team_id: X, next_match_id: null, voided_at: null, match_no: 1 }],
  }, opts);
  db = seed(); // control
  expect((await run(addLuckyLoser, { id: T }, { team_id: Y })).body.code).toBe('TOURNAMENT_FULL');
  db = seed(failWhen('tournament_entries', (q) => q.cols === 'id' && !q.ins.length));
  const r = await run(addLuckyLoser, { id: T }, { team_id: Y });
  expect(r.statusCode).toBeGreaterThanOrEqual(500);
  expect(db.t('tournament_entries')).toHaveLength(1);
});
