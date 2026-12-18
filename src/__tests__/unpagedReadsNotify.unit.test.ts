/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): notification and push fan-outs. A person's devices, a match's
 * followers, line-up and teams were read with no range — PostgREST answers at most 1000 rows, so the 1001st device or
 * person heard nothing. The fake database answers 1000 rows a request; the deciding row is past the 1000th. Test names
 * carry the read's id (UR-nnn): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
const mockSend = jest.fn(async (tokens: string[], _m: unknown) => tokens.length);
jest.mock('../utils/expoPush', () => ({ ...jest.requireActual('../utils/expoPush'), sendPushToTokens: (t: string[], m: unknown) => mockSend(t, m) }));

// eslint-disable-next-line import/first
import { sendPushToUser, sendPushToUsers, notifyUser, notifyUsers, matchFollowerIds, matchAudienceIds } from '../utils/notify';
// eslint-disable-next-line import/first
import { pushBroadcastChunk } from '../controllers/admin.controller';

const U = 'user-me';
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb(seed, { maxRows: 1000 }); return mockDb; };
const devices = (user: string) => many(N, (i) => ({ id: uid('pt', i), user_id: user, token: `ExponentPushToken[${uid('tok', i)}]` }));
const pushed = () => mockSend.mock.calls.flatMap((c) => c[0]);
const lastToken = `ExponentPushToken[${uid('tok', LAST)}]`;
const msg = { type: 'zz_ungated_test', title: 'Hi', body: 'There' };
beforeEach(() => mockSend.mockClear());

test('UR-154 sendPushToUser reaches my 1,100th device', async () => {
  db({ push_tokens: devices(U) });
  await sendPushToUser(U, msg);
  expect(pushed()).toContain(lastToken);
});

test('UR-155 sendPushToUsers reaches my 1,100th device', async () => {
  db({ push_tokens: devices(U) });
  await sendPushToUsers([{ userId: U, ...msg }]);
  expect(pushed()).toContain(lastToken);
});

test('UR-156 notifyUser pushes to my 1,100th device', async () => {
  db({ push_tokens: devices(U), users: [{ id: U, notification_preferences: {} }], notifications: [] });
  await notifyUser({ userId: U, ...msg });
  expect(pushed()).toContain(lastToken);
});

test('UR-157 notifyUsers pushes to my 1,100th device', async () => {
  db({ push_tokens: devices(U), users: [{ id: U, notification_preferences: {}, deleted_at: null }], notifications: [] });
  await notifyUsers([U], msg);
  expect(pushed()).toContain(lastToken);
});

test('UR-158 a match result reaches its 1,100th follower', async () => {
  db({ match_followers: many(N, (i) => ({ id: uid('mf', i), match_id: 'm1', user_id: uid('u', i) })) });
  expect(await matchFollowerIds('m1')).toContain(uid('u', LAST));
});

test('UR-159 a match\'s audience has its 1,100th player', async () => {
  db({ match_participants: many(N, (i) => ({ id: uid('mp', i), match_id: 'm1', user_id: uid('u', i) })), team_members: [] });
  expect(await matchAudienceIds('m1', null, null)).toContain(uid('u', LAST));
});

test('UR-160 a match\'s audience has the 1,100th member of its teams', async () => {
  db({ match_participants: [], team_members: many(N, (i) => ({ id: uid('tm', i), team_id: i % 2 ? 'tA' : 'tB', user_id: uid('u', i) })) });
  expect(await matchAudienceIds('m1', 'tA', 'tB')).toContain(uid('u', LAST));
});

test('UR-140 an admin broadcast reaches a user\'s 1,100th device', async () => {
  db({ push_tokens: devices(U) });
  expect(await pushBroadcastChunk([U], 'News', 'Body')).toBe(N);
  expect(pushed()).toContain(lastToken);
});
