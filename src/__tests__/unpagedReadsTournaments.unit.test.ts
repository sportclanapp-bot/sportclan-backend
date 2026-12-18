/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): a tournament's events (a festival has no cap on them), its
 * organisers, tagged and withdrawn entries, day windows, a knockout's first round, and every team-members read that
 * gates an entry or tells a team. The fake database answers 1000 rows a request, as PostgREST does; each test puts the
 * deciding row past the 1000th. Test names carry the read's id (UR-nnn): its mutant puts that one read back unpaged
 * and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
const mockNotifyUsers = jest.fn(async (..._a: unknown[]) => undefined);
const mockNotifyUnlessBlocked = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: (...a: unknown[]) => mockNotifyUsers(...a),
  notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: (...a: unknown[]) => mockNotifyUnlessBlocked(...a), matchAudienceIds: jest.fn(async () => []),
}));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), isTournamentOrganiserStrict: jest.fn(async () => true) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football', is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => null), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()), targetUserHidden: jest.fn(async () => false) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
const mockAwardBadges = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../controllers/badges.controller', () => ({ ...jest.requireActual('../controllers/badges.controller'), awardBadgesSafe: (...a: unknown[]) => mockAwardBadges(...a) }));

// eslint-disable-next-line import/first
import {
  createTournament, addEvents, attachEventSummaries, rosterOverlapConflict, awardTournamentBadges, categoryRefusalFor,
  replaceWithdrawnTeam, addPointsAdjustment, updateEntry, tellWaitlisted, updateTournament, getTournamentOrganisers,
  getBracket, insertPlayoffs, tellKnockoutChange, loadDayWindows, createLadderChallenge, fitLateTeam, nextBoxRound,
} from '../controllers/tournaments.controller';

const U = '00000000-0000-4000-8000-0000000e0001';
const P = '00000000-0000-4000-8000-0000000e0003';
const T = '00000000-0000-4000-8000-0000000d0002';
const TA = '00000000-0000-4000-8000-0000000d0004';
const TB = '00000000-0000-4000-8000-0000000d0005';
const TC = '00000000-0000-4000-8000-0000000d0006';
const KEY = '00000000-0000-4000-8000-0000000d0030';
const db = (seed: Record<string, Array<Record<string, any>>>, opts: Record<string, unknown> = {}) => { mockDb = fakeDb(seed, { maxRows: 1000, ...opts }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const recipients = () => mockNotifyUsers.mock.calls.flatMap((c) => c[0] as string[]);
/** N members of a team, P the last. */
const members = (team: string, role = 'player') => many(N, (i) => ({ id: uid(`tm-${team.slice(-2)}`, i), team_id: team, user_id: i === LAST ? P : uid('u', i), role }));
const events = (parent: string, extra: (i: number) => Record<string, any> = () => ({})) =>
  many(N, (i) => ({ id: uid('ev', i), parent_id: parent, event_label: `E${i}`, event_order: i, entry_kind: 'singles', status: 'upcoming', created_by: U, ...extra(i) }));
beforeEach(() => { mockNotifyUsers.mockClear(); mockNotifyUnlessBlocked.mockClear(); mockAwardBadges.mockClear(); });

test('UR-108 a retried create returns all 1,100 events the first try made', async () => {
  db({ tournaments: [{ id: T, created_by: U, client_key: KEY, is_parent: true, name: 'Meet' }, ...events(T)] });
  const res = mockRes();
  await createTournament(req(U, {}, { sport_id: 's', name: 'Meet', venue: 'Hall', start_date: '2027-01-01', end_date: '2027-01-02', events: [{ label: 'Open', entry_kind: 'team', format: 'knockout', max_teams: 8 }], idempotency_key: KEY }), res);
  expect(res.body.replayed).toBe(true);
  expect(res.body.tournament.events).toHaveLength(N);
});

test('UR-109 a new event may not take the name of the 1,100th event', async () => {
  db({ tournaments: [{ id: T, created_by: U, is_parent: true, status: 'upcoming', name: 'Meet' }, ...events(T)] });
  const res = mockRes();
  await addEvents(req(U, { id: T }, { events: [{ label: `E${LAST}`, entry_kind: 'singles', format: 'knockout', max_teams: 8 }] }), res);
  expect(res.body.code).toBe('DUPLICATE_EVENT');
});

test('UR-110 a festival in a list carries all 1,100 events', async () => {
  db({ tournaments: events(T) });
  const rows: Array<Record<string, unknown>> = [{ id: T, is_parent: true }];
  await attachEventSummaries(rows);
  expect(rows[0]!.events_count).toBe(N);
});

test('UR-111 the 1,100th player of a team already in another entry is a clash', async () => {
  db({ team_members: [...members(TA), { id: 'tm-b', team_id: TB, user_id: P }], tournament_entries: [{ id: 'eb', tournament_id: T, team_id: TB, status: 'approved' }], teams: [{ id: TB, name: 'B' }], users: [{ id: P, name: 'Pat' }] });
  expect((await rosterOverlapConflict(T, TA))?.playerId).toBe(P);
});

test('UR-112 an approved entry\'s badges are checked for its 1,100th member', async () => {
  db({ team_members: members(TA) });
  await awardTournamentBadges(TA);
  expect(mockAwardBadges.mock.calls.map((c) => c[0])).toContain(P);
});

test('UR-113 a women\'s event refuses a team whose 1,100th member is a man', async () => {
  db({ team_members: members(TA), users: many(N, (i) => ({ id: i === LAST ? P : uid('u', i), name: i === LAST ? 'Pat' : 'W', gender: i === LAST ? 'male' : 'female' })) });
  expect((await categoryRefusalFor({ gender: 'women' } as never, TA, { start_date: null } as never)).why).toMatch(/Pat can’t play/); // integration: p5-sec3's { why, confirm, pair }
});

const gk = (extra: Record<string, unknown> = {}) => ({ id: T, name: 'Cup', format: 'groups_knockout', sport_id: 's', created_by: U, status: 'live', settings: null, entry_kind: 'team', max_teams: 4000, fixtures_generated: true, parent_id: null, is_parent: false, ...extra });
/** 1,100 knockout first-round slots, only the last drawn. */
const ko1 = () => many(N, (i) => ({ id: uid('ko', i), tournament_id: T, group_label: null, bracket: null, round: 1, team_a_id: i === LAST ? TA : null, team_b_id: null, status: 'scheduled' }));

test('UR-115 a withdrawn group team can\'t be replaced once the knockout\'s 1,100th slot is drawn', async () => {
  db({
    tournaments: [gk()], teams: [TA, TB, TC].map((id) => ({ id, name: id, kind: 'club', deleted_at: null })),
    tournament_entries: [{ id: 'e0', tournament_id: T, team_id: TB, status: 'withdrawn', group_label: 'A', seed: 1, team: { name: 'B' } }],
    matches: ko1(), team_members: [],
  });
  const res = mockRes();
  await replaceWithdrawnTeam(Object.assign(req(U, { id: T, entryId: 'e0' }, { team_id: TC }), { internal: { acceptedInvite: true } }) /* SEC-W-8: the captain's accepted replay */, res);
  expect(res.body.code).toBe('KO_DRAWN');
});

test('UR-118 a replacement team\'s 1,100th member hears it is in', async () => {
  const fx = (id: string, a: string, b: string) => ({ id, tournament_id: T, team_a_id: a, team_b_id: b, team_a_name: `n-${a}`, team_b_name: `n-${b}`, status: 'abandoned', winner_team_id: a === TB ? b : a, score_summary: { walkover: true, withdrawal: true }, result_type: 'walkover', round: 1, match_no: 1, group_label: null, voided_at: null });
  db({
    tournaments: [gk({ format: 'league' })], teams: [TA, TB, TC].map((id) => ({ id, name: `n-${id}`, sport_id: 's', kind: 'club', deleted_at: null })),
    tournament_entries: [TB, TA].map((t, i) => ({ id: `e${i}`, tournament_id: T, team_id: t, status: t === TB ? 'withdrawn' : 'approved', seed: i + 1, group_label: null, team: { name: `n-${t}` } })),
    matches: [fx('m1', TB, TA)], team_members: members(TC), tournament_changes: [],
  });
  const res = mockRes();
  await replaceWithdrawnTeam(Object.assign(req(U, { id: T, entryId: 'e0' }, { team_id: TC }), { internal: { acceptedInvite: true } }) /* SEC-W-8: the captain's accepted replay */, res);
  expect(res.statusCode).toBe(200);
  expect(recipients()).toContain(P);
});

test('UR-119 points can\'t be adjusted once the knockout\'s 1,100th slot is drawn', async () => {
  db({ tournaments: [gk()], matches: ko1() });
  const res = mockRes();
  await addPointsAdjustment(req(U, { id: T }, { team_id: TA, points: 1, reason: 'fair play' }), res);
  expect(res.body.code).toBe('KO_DRAWN');
});

test('UR-120 a points adjustment reaches the team\'s 1,100th member', async () => {
  db({ tournaments: [gk({ format: 'league' })], matches: [], tournament_entries: [{ id: 'e', tournament_id: T, team_id: TA, status: 'approved', team: { name: 'A' } }], team_members: members(TA), tournament_changes: [] }, { jsonPaths: true });
  const res = mockRes();
  await addPointsAdjustment(req(U, { id: T }, { team_id: TA, points: 1, reason: 'fair play' }), res);
  expect(res.statusCode).toBe(200);
  expect(recipients()).toContain(P);
});

test('UR-121 a rejected entry reaches the team\'s 1,100th co-captain', async () => {
  db({ tournaments: [gk({ format: 'league', fixtures_generated: false, status: 'upcoming' })], tournament_entries: [{ id: 'e', tournament_id: T, team_id: TA, status: 'pending' }], team_members: members(TA, 'vice_captain'), teams: [{ id: TA, name: 'A' }], matches: [], tournament_changes: [] });
  const res = mockRes();
  await updateEntry(req(U, { id: T, entryId: 'e' }, { status: 'rejected' }), res);
  expect(res.statusCode).toBe(200);
  expect(mockNotifyUnlessBlocked.mock.calls.map((c) => (c[1] as { userId: string }).userId)).toContain(P);
});

test('UR-122 a waitlisted entry reaches the team\'s 1,100th co-captain', async () => {
  db({ team_members: members(TA, 'vice_captain') });
  await tellWaitlisted(TA, U, 'A', 'Cup', T, 'e');
  expect(recipients()).toContain(P);
});

const parent = (extra: Record<string, unknown> = {}) => ({ id: T, name: 'Meet', format: 'knockout', sport_id: 's', created_by: U, status: 'live', settings: null, is_parent: true, parent_id: null, ...extra });

test('UR-123 a festival can\'t be finished while its 1,100th event is still on', async () => {
  db({ tournaments: [parent(), ...events(T, (i) => ({ status: i === LAST ? 'live' : 'completed' }))] });
  const res = mockRes();
  await updateTournament(req(U, { id: T }, { status: 'completed' }), res);
  expect(res.body.code).toBe('EVENTS_UNFINISHED');
});

test('UR-124 an event can\'t be renamed to its 1,100th sibling\'s name', async () => {
  const EV = uid('ev', 0);
  db({ tournaments: [parent(), ...events(T, () => ({ status: 'upcoming', format: 'knockout', sport_id: 's' }))] });
  const res = mockRes();
  await updateTournament(req(U, { id: EV }, { event_label: `E${LAST}` }), res);
  expect(res.body.code).toBe('DUPLICATE_EVENT');
});

test('UR-125 renaming a festival renames all 1,100 events', async () => {
  db({ tournaments: [parent(), ...events(T)] });
  const res = mockRes();
  await updateTournament(req(U, { id: T }, { name: 'Grand Meet' }), res);
  expect(mockDb.tables.tournaments.find((t) => t.id === lastOf('ev'))!.name).toMatch(/Grand Meet/);
});

test('UR-126 cancelling a festival cancels all 1,100 open events', async () => {
  db({ tournaments: [parent(), ...events(T)], tournament_entries: [], matches: [] });
  const res = mockRes();
  await updateTournament(req(U, { id: T }, { status: 'cancelled' }), res);
  expect(mockDb.tables.tournaments.find((t) => t.id === lastOf('ev'))!.status).toBe('cancelled');
});

test('UR-127 a tournament lists all 1,100 co-organisers', async () => {
  db({ tournaments: [{ id: T, created_by: U, creator: { id: U } }], tournament_organisers: many(N, (i) => ({ id: uid('to', i), tournament_id: T, user_id: uid('u', i), role: 'co', created_at: '2026-01-01', user: { id: uid('u', i) } })) });
  const res = mockRes();
  await getTournamentOrganisers(req(U, { id: T }), res);
  expect(res.body.co_organisers).toHaveLength(N);
});

const ko = { id: T, name: 'Open', format: 'knockout', settings: {}, sport_id: 's' };

test('UR-128 the draw shows all 1,100 entry tags', async () => {
  db({ tournaments: [ko], matches: [], tournament_entries: many(N, (i) => ({ id: uid('te', i), tournament_id: T, team_id: uid('t', i), entry_tag: 'WC', status: 'approved' })) });
  const res = mockRes();
  await getBracket(req(U, { id: T }), res);
  expect(Object.keys(res.body.tags)).toHaveLength(N);
});

test('UR-129 the draw knows all 1,100 withdrawn entries', async () => {
  db({ tournaments: [ko], matches: [], tournament_entries: many(N, (i) => ({ id: uid('te', i), tournament_id: T, team_id: uid('t', i), entry_tag: null, status: 'withdrawn' })) });
  const res = mockRes();
  await getBracket(req(U, { id: T }), res);
  expect(res.body.withdrawn).toHaveLength(N);
});

test('UR-130 drawn play-offs reach the 1,100th member of the top four', async () => {
  db({ tournaments: [{ id: T, name: 'League', sport_id: 's', created_by: U }], matches: [], team_members: members(TA) });
  await insertPlayoffs(T, [TA, TB, TC, KEY], { [TA]: 'A' }, []);
  expect(recipients()).toContain(P);
});

test('UR-131 a changed knockout match reaches the 1,100th member of its teams', async () => {
  db({ team_members: members(TA), tournament_changes: [] });
  await tellKnockoutChange(T, { plan: [{ id: 'k', a: { id: TA, name: 'A' }, b: null }] as never, changed: ['k'] },
    [{ id: 'k', status: 'scheduled', team_a_id: TB, team_b_id: null, team_a_name: 'B', team_b_name: 'TBD', winner_team_id: null }] as never, U, 'a result');
  expect(recipients()).toContain(P);
});

test('UR-132 the schedule reads all 1,100 days\' windows', async () => {
  const day = (i: number) => new Date(Date.UTC(2027, 0, 1) + i * 86400000).toISOString().slice(0, 10);
  db({ tournaments: [{ id: T, parent_id: null }], tournament_days: many(N, (i) => ({ id: uid('td', i), tournament_id: T, day_date: day(i), start_time: '09:00', end_time: '18:00' })) });
  expect((await loadDayWindows(T)).size).toBe(N);
});

const ladder = () => ({
  tournaments: [{ id: T, name: 'Ladder', format: 'ladder', settings: { ladder: {} }, fixtures_generated: true, status: 'live', sport_id: 's', entry_kind: 'team' }],
  tournament_entries: [TA, TB].map((t, i) => ({ id: `e${i}`, tournament_id: T, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', team: { name: `n${i}` } })),
  matches: [] as Array<Record<string, any>>, team_members: [] as Array<Record<string, any>>,
});

test('UR-133 a challenge made at once with another (the 1,100th open match) is refused', async () => {
  const seed = ladder();
  let added = false;
  db(seed, {
    fail: (t: string, op: string) => {
      // As the new match is written, 1,100 other open matches arrive (another tap, other players): the last involves the challenger.
      if (t === 'matches' && op === 'insert' && !added) {
        added = true;
        mockDb.tables.matches.push(...many(N, (i) => ({ id: uid('om', i), tournament_id: T, status: 'scheduled', voided_at: null, created_at: '2026-01-01T00:00:00Z', team_a_id: i === LAST ? TB : uid('x', i), team_b_id: uid('y', i) })));
      }
      return null;
    },
  });
  const res = mockRes();
  await createLadderChallenge(req(U, { id: T }, { defender_team_id: TA, challenger_team_id: TB }), res);
  expect(res.statusCode).toBe(409);
});

test('UR-134 a ladder challenge reaches the defender\'s 1,100th member', async () => {
  db({ ...ladder(), team_members: members(TA) });
  const res = mockRes();
  await createLadderChallenge(req(U, { id: T }, { defender_team_id: TA, challenger_team_id: TB }), res);
  expect(res.statusCode).toBe(200);
  expect(recipients()).toContain(P);
});

test('UR-114 a late team takes the bye of the weakest seed, the 1,100th entry', async () => {
  const LATE = '00000000-0000-4000-8000-0000000d0040';
  const [X, Y] = [lastOf('t'), uid('t', 5)];
  db({
    tournaments: [{ id: T, name: 'Open', format: 'knockout', sport_id: 's', created_by: U, status: 'upcoming', settings: {}, entry_kind: 'team', max_teams: 4000, fixtures_generated: true, parent_id: null, is_parent: false, start_date: '2027-03-01', registration_deadline: null }],
    teams: [{ id: LATE, name: 'Late', kind: 'club', deleted_at: null }],
    tournament_entries: many(N, (i) => ({ id: uid('te', i), tournament_id: T, team_id: uid('t', i), status: 'approved', seed: i + 1, group_label: null })),
    matches: [X, Y].map((t, k) => ({ id: `bye-${k}`, tournament_id: T, round: 1, match_no: k, team_a_id: t, team_b_id: null, team_a_name: t, team_b_name: 'BYE', status: 'scheduled', winner_team_id: null, scheduled_at: '2027-03-01T10:00:00Z', voided_at: null, bracket: null, next_match_id: null })),
    team_members: [], tournament_days: [], tournament_changes: [],
  });
  const out = await fitLateTeam(T, LATE, U);
  const late = mockDb.tables.matches.filter((m) => m.team_a_id === LATE || m.team_b_id === LATE);
  expect([out.status, late.map((m) => [m.team_a_id, m.team_b_id].find((x) => x !== LATE))]).toEqual([200, [X]]);
});

test('UR-135 a newcomer\'s box reaches its team\'s 1,100th member', async () => {
  db({
    tournaments: [{ id: T, name: 'Box', format: 'box', settings: { box: { size: 4, up: 1, down: 1, round: 1 } }, fixtures_generated: true, status: 'live', sport_id: 's', entry_kind: 'team', tiebreaker_rules: [], start_date: '2027-03-01' }],
    tournament_entries: [
      ...[TB, TC].map((t, i) => ({ id: `e${i}`, tournament_id: T, team_id: t, status: 'approved', group_label: '1', seed: i + 1, entered_at: '2026-10-01T00:00:00Z', team: { name: `n${i}` } })),
      { id: 'e-new', tournament_id: T, team_id: TA, status: 'approved', group_label: null, seed: null, entered_at: '2026-11-01T00:00:00Z', team: { name: 'New' } },
    ],
    matches: [], team_members: members(TA), tournament_days: [], tournament_changes: [],
  }, { jsonPaths: true });
  const res = mockRes();
  await nextBoxRound(req(U, { id: T }), res);
  expect(res.statusCode).toBe(200);
  expect(recipients()).toContain(P);
});
