/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): a user's own line-ups (the "starts in 15 minutes" check on
 * opening the app), their blocked list, and the blocks either way that discovery leaves out. The fake database answers
 * 1000 rows a request, as PostgREST does; each test puts the deciding row past the 1000th. Test names carry the read's
 * id (UR-nnn): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
const mockNotifyUser = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: (...a: unknown[]) => mockNotifyUser(...a), notifyUsers: jest.fn(async () => undefined) }));

// eslint-disable-next-line import/first
import { runSmartNotifications, getBlockedUsers, discoverPlayers } from '../controllers/users.controller';

const U = '00000000-0000-4000-8000-0000000e0001';
const P = '00000000-0000-4000-8000-0000000e0003';
const FOOTBALL = '00000000-0000-4000-8000-0000000c0001';
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb(seed, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
beforeEach(() => mockNotifyUser.mockClear());

test('UR-136 opening the app reminds me of my 1,100th line-up\'s match, starting soon', async () => {
  const soon = new Date(Date.now() + 5 * 60000).toISOString();
  db({
    match_participants: many(N, (i) => ({ id: uid('mp', i), user_id: U, match_id: uid('m', i), match: { id: uid('m', i), team_a_name: 'A', team_b_name: 'B', team_a_id: null, team_b_id: null, scheduled_at: i === LAST ? soon : '2026-01-01T10:00:00Z', status: i === LAST ? 'scheduled' : 'completed', voided_at: null } })),
    notification_sends: [], notifications: [], users: [{ id: U, last_active_at: null }],
  });
  await runSmartNotifications(U);
  expect(mockNotifyUser.mock.calls.map((c) => (c[0] as { data: { matchId: string } }).data.matchId)).toContain(lastOf('m'));
});

test('UR-137 my blocked list has all 1,100 people', async () => {
  db({ user_blocks: many(N, (i) => ({ id: uid('b', i), blocker_id: U, blocked_id: uid('u', i), created_at: '2026-01-01', users: { id: uid('u', i), name: 'X' } })) });
  const res = mockRes();
  await getBlockedUsers(req(U), res);
  expect(res.body.users).toHaveLength(N);
});

const discover = (blocks: Array<Record<string, any>>) => db({
  sports: [{ id: FOOTBALL, slug: 'football', name: 'Football', is_active: true }],
  users: [{ id: U, city_id: null }, { id: P, name: 'Pat', username: 'pat', deleted_at: null, discoverability: 'everyone', is_test_seed: false }],
  user_sport_profiles: [{ id: 'usp-me', user_id: U, sport_id: FOOTBALL, rating: 1200 }, { id: 'usp-p', user_id: P, sport_id: FOOTBALL, rating: 1200, last_match_at: '2026-12-01', matches_played: 3, wins: 1, play_type: ['Singles'] }],
  user_blocks: blocks, follow_relationships: [],
});

test('UR-138 discovery leaves out the 1,100th person I blocked', async () => {
  discover(many(N, (i) => ({ id: uid('b', i), blocker_id: U, blocked_id: i === LAST ? P : uid('u', i) })));
  const res = mockRes();
  await discoverPlayers(req(U, {}, {}, { sport_id: FOOTBALL }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.players.map((p: { id?: string; user_id?: string }) => p.id ?? p.user_id)).not.toContain(P);
});

test('UR-139 discovery leaves out the 1,100th person who blocked me', async () => {
  discover(many(N, (i) => ({ id: uid('b', i), blocker_id: i === LAST ? P : uid('u', i), blocked_id: U })));
  const res = mockRes();
  await discoverPlayers(req(U, {}, {}, { sport_id: FOOTBALL }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.players.map((p: { id?: string; user_id?: string }) => p.id ?? p.user_id)).not.toContain(P);
});

test('discovery (the control for UR-138/139): with no blocks, Pat is found', async () => {
  discover([]);
  const res = mockRes();
  await discoverPlayers(req(U, {}, {}, { sport_id: FOOTBALL }), res);
  expect(res.body.players.map((p: { id?: string; user_id?: string }) => p.id ?? p.user_id)).toContain(P);
});
