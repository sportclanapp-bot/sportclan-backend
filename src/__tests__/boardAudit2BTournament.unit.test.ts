/**
 * Board audit round 2 (class sweep) · tournament gates: a failed read never crowns a league, seeds a knockout on a
 * guess, moves points under a drawn knockout, lets an entry past the cap or unlocks a locked edit.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/blocks', () => ({ isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's-fb', slug: 'football', is_active: true })) }));
// eslint-disable-next-line import/first
import { crownLeagueChampion, maybeSeedKnockout, addPointsAdjustment, createEntry, updateTournament } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { enterSelf } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';

const id = (n: number) => `d4d4d4d4-d4d4-4d4d-8d4d-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const CAP = id(3); const A = id(10); const B = id(11); const C = id(12); const D = id(13);
const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
const failWhen = (table: string, when: (q: Q) => boolean = () => true) => ({ fail: (t: string, op: string, q: Q) => (t === table && op === 'select' && when(q) ? boom : null) });

const run = async (fn: any, userId: string, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: { id: T }, query: {}, body, headers: {} } as any, r);
  return r;
};

const tournament = (o: object = {}) => ({ id: T, name: 'Cup', format: 'league', status: 'live', created_by: ORG, parent_id: null, is_parent: false, sport_id: 's-fb', settings: { v: 1 }, tiebreaker_rules: [], champion_team_id: null, match_rules: null, entry_kind: 'team', max_teams: null, fixtures_generated: true, registration_deadline: null, start_date: '2026-12-01', end_date: null, ...o });
const m = (n: number, a: string | null, b: string | null, o: object = {}) => ({ id: id(100 + n), tournament_id: T, team_a_id: a, team_b_id: b, team_a_name: a ?? 'TBD', team_b_name: b ?? 'TBD', status: 'completed', winner_team_id: a, voided_at: null, score_summary: { A: { score: 1 }, B: { score: 0 } }, overs: null, round: 1, match_no: n, group_label: null, bracket: null, next_match_id: null, ...o });
const entries = (ids: string[], group: (i: number) => string | null = () => null) => ids.map((t, i) => ({ id: id(200 + i), tournament_id: T, team_id: t, status: 'approved', seed: null, entered_at: null, club: null, group_label: group(i), team: { id: t, name: t, short_name: null } }));

describe('the league is not crowned on a failed "games still to play" count', () => {
  const seed = (matches: object[], opts = {}) => fakeDb({ tournaments: [tournament({ status: 'live' })], tournament_entries: entries([A, B]), matches: matches as never, teams: [{ id: A, name: 'A' }, { id: B, name: 'B' }], team_members: [], tournament_organisers: [], tournament_changes: [] }, opts);
  const oneLeft = () => [m(1, A, B), m(2, B, A, { status: 'scheduled', winner_team_id: null, score_summary: {} })];
  test('control: every game played crowns; one still to play does not', async () => {
    db = seed([m(1, A, B)]);
    await crownLeagueChampion(T);
    expect(db.t('tournaments')[0]!.champion_team_id).toBe(A);
    db = seed(oneLeft());
    await crownLeagueChampion(T);
    expect(db.t('tournaments')[0]!.champion_team_id).toBeNull();
  });
  test('crownLeagueChampion: the failed count throws and nothing is written', async () => {
    db = seed(oneLeft(), failWhen('matches', (q) => q.cols === 'id' && q.ins.includes('status')));
    await expect(crownLeagueChampion(T)).rejects.toThrow(ReadFailed);
    expect(db.t('tournaments')[0]!.champion_team_id).toBeNull();
    expect(db.t('tournaments')[0]!.status).toBe('live');
  });
});

describe('the knockout is not seeded on a guessed set-up', () => {
  const seed = (opts = {}) => fakeDb({
    tournaments: [tournament({ format: 'groups_knockout', num_groups: 2, group_size: 2, qualifiers_per_group: 1 })],
    tournament_entries: entries([A, B, C, D], (i) => (i < 2 ? 'A' : 'B')),
    matches: [m(1, A, B, { round: 0, group_label: 'A' }), m(2, C, D, { round: 0, group_label: 'B' }), m(3, null, null, { status: 'scheduled', winner_team_id: null, score_summary: {} })],
    teams: [], team_members: [], tournament_organisers: [], tournament_changes: [],
  }, opts);
  const final = () => db.t('matches').find((x) => x.id === id(103))!;
  test('control: the two group winners meet', async () => {
    db = seed();
    await maybeSeedKnockout(T);
    expect([final().team_a_id, final().team_b_id].sort()).toEqual([A, C]);
  });
  test('getGroupsConfig: a failed read throws and no slot is written', async () => {
    db = seed(failWhen('tournaments', (q) => q.cols === 'num_groups, group_size, qualifiers_per_group'));
    await expect(maybeSeedKnockout(T)).rejects.toThrow(ReadFailed);
    expect([final().team_a_id, final().team_b_id]).toEqual([null, null]);
  });
});

describe('table points are not moved on a failed knockout read', () => {
  const seed = (drawn: boolean, opts = {}) => fakeDb({
    tournaments: [tournament({ format: 'groups_knockout', qualifiers_per_group: 1 })], tournament_entries: entries([A, B], () => 'A'),
    matches: [m(3, drawn ? A : null, drawn ? B : null, { status: 'scheduled', winner_team_id: null, score_summary: {} })],
    teams: [], team_members: [], tournament_organisers: [], tournament_changes: [],
  }, opts);
  const body = { team_id: A, points: -2, reason: 'ineligible player' };
  const adj = () => (db.t('tournaments')[0]!.settings as { pointAdjustments?: unknown[] }).pointAdjustments ?? [];
  test('control: drawn → KO_DRAWN', async () => {
    db = seed(true);
    expect((await run(addPointsAdjustment, ORG, body)).body.code).toBe('KO_DRAWN');
  });
  test('pointsAdjustGuard: the failed read is a 5xx, no adjustment', async () => {
    db = seed(true, failWhen('matches', (q) => q.cols === 'team_a_id, team_b_id'));
    const r = await run(addPointsAdjustment, ORG, body);
    expect(r.statusCode).toBeGreaterThanOrEqual(500);
    expect(adj()).toEqual([]);
  });
});

describe('the entry cap', () => {
  const seed = (settings: object, opts = {}) => fakeDb({
    tournaments: [tournament({ status: 'upcoming', max_teams: 1, fixtures_generated: false, settings })],
    teams: [{ id: B, name: 'B', sport_id: 's-fb', kind: 'club', created_by: CAP }],
    team_members: [{ team_id: B, user_id: CAP, role: 'captain' }], tournament_entries: entries([A]), tournament_organisers: [], tournament_changes: [],
    users: [{ id: CAP, name: 'Cap', username: 'cap' }], matches: [],
  }, opts);
  const count = failWhen('tournament_entries', (q) => q.cols === 'id' && q.ins.includes('status'));
  test('control: full refuses', async () => {
    db = seed({ v: 1, waitlist: false });
    expect((await run(createEntry, CAP, { team_id: B })).body.code).toBe('TOURNAMENT_FULL');
  });
  test('entryRefusal: a failed count is never "there is room"', async () => {
    db = seed({ v: 1, waitlist: false }, count);
    expect((await run(createEntry, CAP, { team_id: B })).statusCode).toBeGreaterThanOrEqual(500);
    expect(db.t('tournament_entries')).toHaveLength(1);
  });
  test('the waitlist "is it full" count: a failed count lands no entry', async () => {
    db = seed({ v: 1, entry: 'open' }, count);
    expect((await run(createEntry, CAP, { team_id: B })).statusCode).toBeGreaterThanOrEqual(500);
    expect(db.t('tournament_entries')).toHaveLength(1);
  });
  const players = (opts = {}) => fakeDb({
    tournaments: [tournament({ status: 'upcoming', max_teams: 1, fixtures_generated: false, entry_kind: 'singles', settings: { v: 1, waitlist: false } })],
    tournament_entries: entries([A]), users: [{ id: CAP, name: 'Cap', username: 'cap', gender: 'male', dob: '1990-01-01' }], teams: [], team_members: [], tournament_organisers: [], tournament_changes: [], matches: [],
  }, opts);
  test('singles control: full refuses', async () => {
    db = players();
    expect((await run(enterSelf, CAP)).body.code).toBe('TOURNAMENT_FULL');
  });
  test('singles / doubles entry: a failed count lands no entry', async () => {
    db = players(count);
    expect((await run(enterSelf, CAP)).statusCode).toBeGreaterThanOrEqual(500);
    expect(db.t('tournament_entries')).toHaveLength(1);
    expect(db.t('teams')).toHaveLength(0);
  });
});

describe('updateTournament gates', () => {
  const seed = (opts = {}) => fakeDb({
    tournaments: [tournament({ max_teams: 4 })], tournament_entries: entries([A, B, C]), matches: [m(1, A, B)],
    teams: [], team_members: [], tournament_organisers: [], tournament_changes: [], tournament_day_windows: [], sports: [{ id: 's-fb', slug: 'football' }],
  }, opts);
  const row = () => db.t('tournaments')[0]!;
  const cases: Array<[string, object, string, (q: Q) => boolean, string]> = [
    ['max_teams below the approved teams', { max_teams: 2 }, 'tournament_entries', (q) => q.cols === 'id', 'MAX_BELOW_APPROVED'],
    ['back to upcoming after play', { status: 'upcoming' }, 'matches', (q) => q.cols === 'id' && q.ins.includes('status'), 'TOURNAMENT_STARTED'],
    ['points after a result (tournamentHasResult)', { settings: { points: { win: 2, draw: 1, loss: 0 } } }, 'matches', (q) => q.cols === 'id', 'POINTS_LOCKED'],
  ];
  test.each(cases)('control: %s is refused', async (_n, body, _t, _w, code) => {
    db = seed();
    expect((await run(updateTournament, ORG, body)).body.code).toBe(code);
  });
  test.each(cases)('%s: a failed read is a 5xx and nothing changes', async (_n, body, table, when) => {
    db = seed(failWhen(table, when));
    const before = JSON.stringify(row());
    expect((await run(updateTournament, ORG, body)).statusCode).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(row())).toBe(before);
  });
});
