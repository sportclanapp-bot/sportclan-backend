/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): the standings' pending fixtures, a removed official's seats
 * across a festival's events, the officials list, the player of the week's matches, and the daily notice jobs (open
 * matches, the inactive users near them, match reminders, re-engagement's cooldown). The fake database answers 1000
 * rows a request, as PostgREST does; each test puts the deciding row past the 1000th. Test names carry the read's id
 * (UR-nnn): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
const mockNotifyUser = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUser: (...a: unknown[]) => mockNotifyUser(...a),
  notifyUsers: jest.fn(async () => undefined),
}));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: async () => true, isTournamentOrganiserStrict: async () => true }));
// UR-011: a finished one-round Swiss, given whole (the Swiss's own reads have their own tests).
const mockSwissContext = jest.fn();
jest.mock('../controllers/tournaments.controller', () => ({ ...jest.requireActual('../controllers/tournaments.controller'), swissContext: (...a: unknown[]) => mockSwissContext(...a) }));

// eslint-disable-next-line import/first
import {
  getTournamentStandings, clearRemovedOfficialSeats, getTournamentOfficials, getPlayerOfWeek,
  runSmartMatchNotifications, runMatchReminderSweep, runReEngagement,
} from '../controllers/features.controller';
// eslint-disable-next-line import/first
import { exportTrf } from '../controllers/boardExports.controller';
// eslint-disable-next-line import/first
import { pointsFor } from '../utils/standings';

const U = '00000000-0000-4000-8000-0000000e0001';
const P = '00000000-0000-4000-8000-0000000e0003';
const Q = '00000000-0000-4000-8000-0000000e0004';
const T = '00000000-0000-4000-8000-0000000d0002';
const T1 = '00000000-0000-4000-8000-0000000d0011';
const T2 = '00000000-0000-4000-8000-0000000d0012';
const CITY = '00000000-0000-4000-8000-0000000b0001';
const CITY2 = '00000000-0000-4000-8000-0000000b0002';
const FOOTBALL = '00000000-0000-4000-8000-0000000c0001';
const CHESS = '00000000-0000-4000-8000-0000000c0005';
const sports = [{ id: FOOTBALL, slug: 'football', name: 'Football', is_active: true }, { id: CHESS, slug: 'chess', name: 'Chess', is_active: true }];
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb({ sports, ...seed }, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600000).toISOString();
const notified = () => (mockDb.tables.notifications ?? []).map((n) => n.user_id as string);
beforeEach(() => mockNotifyUser.mockClear());

test('UR-012 a group with a fixture still to play (the 1,100th pending) asks for no draw of lots', async () => {
  db({
    tournaments: [{ id: T, sport_id: FOOTBALL, format: 'groups_knockout', tiebreaker_rules: [], qualifiers_per_group: 1, settings: {}, fixtures_generated: true, status: 'live' }],
    tournament_entries: [T1, T2].map((t) => ({ id: `e-${t}`, tournament_id: T, team_id: t, group_label: 'A', status: 'approved', team: { id: t, name: t, short_name: null } })),
    matches: [
      { id: 'played', tournament_id: T, team_a_id: T1, team_b_id: T2, winner_team_id: null, status: 'completed', group_label: 'A', round: 1, score_summary: { A: { score: 1 }, B: { score: 1 } }, voided_at: null },
      // 1,000 pending fixtures in group B, then group A's last one.
      ...many(N, (i) => ({ id: uid('pm', i), tournament_id: T, team_a_id: null, team_b_id: null, status: 'scheduled', group_label: i < 1000 ? 'B' : 'A', round: 2, voided_at: null })),
    ],
  });
  const res = mockRes();
  await getTournamentStandings(req(U, { id: T }), res);
  expect(res.body.standings).toHaveLength(2);
  expect(res.body.level).toEqual([]);
});

test('UR-013 removing an official clears their seat in the festival\'s 1,100th event', async () => {
  db({
    tournament_officials: [],
    tournaments: many(N, (i) => ({ id: uid('ev', i), parent_id: T })),
    matches: [{ id: 'm-last', tournament_id: lastOf('ev'), umpire_id: P, scorer_id: null, status: 'scheduled' }],
  });
  expect(await clearRemovedOfficialSeats(T, P)).toBe(1);
  expect(mockDb.tables.matches[0]!.umpire_id).toBeNull();
});

test('UR-014 a tournament lists all 1,100 officials', async () => {
  db({
    tournaments: [{ id: T, parent_id: null }],
    tournament_officials: many(N, (i) => ({ id: uid('of', i), tournament_id: T, role: 'umpire', created_at: '2026-01-01', user: { id: uid('u', i), name: 'O', deleted_at: null } })),
  });
  const res = mockRes();
  await getTournamentOfficials(req(U, { id: T }), res);
  expect(res.body.officials).toHaveLength(N);
});

test('UR-015 the player of the week counts their one chess match this week after 1,099 football ones', async () => {
  const week = hoursFromNow(-24);
  const match = (sport: string) => ({ sport_id: sport, status: 'completed', voided_at: null, completed_at: week });
  db({
    user_sport_profiles: [{ id: 'usp', user_id: P, sport_id: CHESS, rating: 1500, wins: 3, matches_played: 3, last_match_at: week }],
    users: [{ id: P, name: 'P', username: 'p', deleted_at: null, is_test: false }],
    match_participants: many(N, (i) => ({ id: uid('mp', i), user_id: P, match: match(i === LAST ? CHESS : FOOTBALL) })),
  });
  const res = mockRes();
  await getPlayerOfWeek(req(U), res);
  expect(res.body.players.map((p: { sport_id: string }) => p.sport_id)).toEqual([CHESS]);
});

test('UR-016 the open-match nudge reaches a city whose only open match is the 1,100th of today', async () => {
  db({
    matches: many(N, (i) => ({ id: uid('om', i), team_a_id: null, team_a_name: 'Host', venue: 'Ground', city_id: i === LAST ? CITY2 : CITY, is_open: true, players_needed: 2, status: 'scheduled', scheduled_at: hoursFromNow(1) })),
    users: [{ id: P, city_id: CITY2, name: 'P', last_active_at: hoursFromNow(-24 * 5), deleted_at: null, notification_preferences: {} }],
    notification_sends: [], notifications: [],
  });
  await runSmartMatchNotifications();
  expect(notified()).toContain(P);
});

test('UR-017 the open-match nudge reaches the city\'s 1,100th inactive user', async () => {
  db({
    matches: [{ id: 'om', team_a_id: null, team_a_name: 'Host', venue: 'Ground', city_id: CITY, is_open: true, players_needed: 2, status: 'scheduled', scheduled_at: hoursFromNow(1) }],
    users: many(N, (i) => ({ id: uid('u', i), city_id: CITY, name: 'U', last_active_at: hoursFromNow(-24 * 5), deleted_at: null, notification_preferences: {} })),
    notification_sends: [], notifications: [],
  });
  await runSmartMatchNotifications();
  expect(notified()).toContain(lastOf('u'));
});

test('UR-018 the match reminder reaches the umpire of the 1,100th match starting soon', async () => {
  db({
    matches: many(N, (i) => ({ id: uid('sm', i), team_a_name: 'A', team_b_name: 'B', team_a_id: null, team_b_id: null, scheduled_at: hoursFromNow(0.1), umpire_id: i === LAST ? P : null, status: 'scheduled', voided_at: null })),
    match_participants: [], notification_sends: [],
  });
  await runMatchReminderSweep();
  expect(mockNotifyUser.mock.calls.map((c) => (c[0] as { userId: string }).userId)).toContain(P);
});

test('UR-019 re-engagement skips a user re-engaged this week (the 1,100th send), and still reaches others', async () => {
  db({
    notification_sends: many(N, (i) => ({ id: uid('ns', i), user_id: i === LAST ? P : uid('u', i), job_type: 'reengagement', sent_on: new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10) })), // three days ago: cooling, not today's send
    users: [P, Q].map((id) => ({ id, name: 'X', city_id: null, last_active_at: hoursFromNow(-24 * 30), deleted_at: null, notification_preferences: {} })),
    notifications: [], follow_relationships: [],
  });
  await runReEngagement();
  expect(notified()).toContain(Q);
  expect(notified()).not.toContain(P);
});

const X = '00000000-0000-4000-8000-0000000a0001';
const Y = '00000000-0000-4000-8000-0000000a0002';
test('UR-011 the rating report names the 1,100th deputy arbiter', async () => {
  const games = [{ id: 'g1', round: 1, team_a_id: X, team_b_id: Y, status: 'completed', winner_team_id: X, score_summary: {}, scheduled_at: '2026-12-01T10:00:00Z' }];
  mockSwissContext.mockResolvedValueOnce({ slug: 'chess', ms: games, sw: { rounds: 1, paired: 1 }, scoreIds: [X, Y], nameOf: new Map([[X, 'X'], [Y, 'Y']]), settings: { swiss: { rounds: 1, paired: 1, tpn: [X, Y] } }, pts: pointsFor('chess'), t: { id: T } });
  db({
    tournaments: [{ id: T, name: 'Open', settings: { swiss: { rounds: 1, paired: 1, tpn: [X, Y] } }, tiebreaker_rules: [], sport_id: CHESS, created_by: U, parent_id: null }],
    tournament_entries: [X, Y].map((t) => ({ id: `e-${t}`, tournament_id: T, team_id: t, status: 'approved', team: { id: t, name: t } })),
    tournament_officials: many(N, (i) => ({ id: uid('of', i), tournament_id: T, user_id: uid('u', i), role: 'deputy_referee' })),
    users: [{ id: lastOf('u'), name: 'Last Deputy' }],
    team_members: [],
  });
  const res = mockRes();
  await exportTrf(req(U, { id: T }, {}, { format: 'json' }), res);
  expect(String(res.body.file)).toContain('Last Deputy');
});
