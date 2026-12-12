/**
 * Phase 5 security SEC-W-9 (S-22; Dipak 12 Dec 2026): "Who can message you" was skipped by a gift's note and a play
 * invite's message, by being put in a casual match's line-up (straight into its chat), and a member who left a match
 * chat was put back by the sync.
 *  - a gift / invite still goes; its words follow the receiver's "Who can message you" (message_withheld);
 *  - someone the creator adds to a casual match's line-up joins its chat only once they accept ("In"), or join /
 *    open it themselves; a tournament fixture's line-up as before;
 *  - a casual match's chat can be left, and the sync never puts the leaver back (opening it again does).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(async () => undefined), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/chatPush', () => ({ pushChatMessage: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
// eslint-disable-next-line import/first
import { getMatchChat } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { leaveGroup, getChat } from '../controllers/messages.controller';
// eslint-disable-next-line import/first
import { syncMatchChatMembers } from '../utils/matchChat';
// eslint-disable-next-line import/first
import { setMatchAvailability } from '../controllers/matchFeatures.controller';
// eslint-disable-next-line import/first
import { createInvite } from '../controllers/invites.controller';
// eslint-disable-next-line import/first
import { mayMessage } from '../utils/messagePrivacy';
// eslint-disable-next-line import/first
import { sendGift } from '../controllers/gifts.controller';

const M = 'mmmmmmmm-mmmm-4mmm-8mmm-000000000009'; const C = 'cccccccc-cccc-4ccc-8ccc-000000000009';
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'; const ADDED = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; const QUIET = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; const FAN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004';
const SPORT = 'eeeeeeee-eeee-4eee-8eee-000000000001';
const res = () => { const r: any = { statusCode: 200, body: null, once: jest.fn(), on: jest.fn() }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; }); return r; };
const live = () => db.t('chat_participants').filter((x: any) => x.chat_id === C && !x.left_at).map((x: any) => x.user_id).sort();

beforeEach(() => {
  db = fakeDb({
    matches: [{ id: M, chat_id: C, team_a_name: 'A', team_b_name: 'B', created_by: ORG, umpire_id: null, scorer_id: null, tournament_id: null, team_a_id: null, team_b_id: null, status: 'scheduled' }],
    chats: [{ id: C, deleted_at: null, is_group: true, name: 'A vs B Chat', created_by: ORG }],
    tournaments: [],
    users: [ORG, ADDED, QUIET, FAN].map((id) => ({ id, deleted_at: null, message_privacy: id === QUIET ? 'nobody' : 'everyone' })),
    match_participants: [{ id: 'mp1', match_id: M, user_id: ADDED, team_side: 'B' }],
    match_availability: [],
    chat_participants: [{ id: 'c0', chat_id: C, user_id: ORG, role: 'admin', left_at: null, removed_by: null }],
    follow_relationships: [], user_blocks: [], invites: [], sports: [{ id: SPORT, is_active: true, name: 'Football' }],
  });
});

test('put in a casual line-up by the creator: not in the chat until they accept ("In")', async () => {
  await syncMatchChatMembers(M);
  expect(live()).toEqual([ORG]);
  const r = res();
  await setMatchAvailability({ userId: ADDED, params: { id: M }, body: { status: 'available' } } as any, r);
  expect(r.statusCode).toBe(200);
  await syncMatchChatMembers(M); // the sync setMatchAvailability schedules after its answer
  expect(live()).toEqual([ADDED, ORG].sort());
});

test('opening the chat themselves is their say: in', async () => {
  const r = res();
  await getMatchChat({ userId: ADDED, params: { id: M } } as any, r);
  expect(r.statusCode).toBe(200);
  expect(live()).toContain(ADDED);
});

test('a casual match’s chat can be left, and the sync never puts them back; opening it again does', async () => {
  db.t('match_availability').push({ match_id: M, user_id: ADDED, status: 'available' });
  await syncMatchChatMembers(M);
  expect(live()).toContain(ADDED);
  const r = res();
  await leaveGroup({ userId: ADDED, params: { id: C }, body: {}, headers: {} } as any, r);
  expect(r.statusCode).toBe(200);
  await syncMatchChatMembers(M);
  expect(live()).not.toContain(ADDED);
  await getMatchChat({ userId: ADDED, params: { id: M } } as any, res());
  expect(live()).toContain(ADDED);
});

test('a tournament fixture’s chat still can’t be left (Q38)', async () => {
  db.t('matches')[0]!.tournament_id = 'tttttttt-tttt-4ttt-8ttt-000000000001';
  const r = res();
  await leaveGroup({ userId: ADDED, params: { id: C }, body: {}, headers: {} } as any, r);
  expect(r.statusCode).toBe(409);
});

test('"Who can message you": a play invite still goes, its message doesn’t; the rule itself', async () => {
  expect(await mayMessage(FAN, QUIET)).toBe(false);
  expect(await mayMessage(FAN, ADDED)).toBe(true);
  const r = res();
  await createInvite({ userId: FAN, body: { receiver_id: QUIET, sport_id: SPORT, message: 'join my team?' } } as any, r);
  expect(r.statusCode).toBe(200);
  expect(r.body.message_withheld).toBe(true);
  expect(db.t('invites')).toEqual([expect.objectContaining({ receiver_id: QUIET, message: null })]);
  db.t('users').find((u) => u.id === QUIET)!.message_privacy = 'followers';
  expect(await mayMessage(FAN, QUIET)).toBe(false);
  db.t('follow_relationships').push({ id: 'f', follower_id: FAN, following_id: QUIET });
  expect(await mayMessage(FAN, QUIET)).toBe(true);
});

test('a gift still goes; its note follows "Who can message you"', async () => {
  for (const u of db.t('users')) (u as Record<string, unknown>).coin_balance = 100;
  const sent: Array<Record<string, unknown>> = [];
  (db.client as any).rpc = jest.fn(async (fn: string, args: Record<string, unknown>) => { if (fn === 'send_gift') sent.push(args); return { data: { status: 'sent', gift: { id: 'g' }, new_balance: 85 }, error: null }; });
  const quiet = res();
  await sendGift({ userId: FAN, body: { receiverId: QUIET, giftId: 'gold_trophy', message: 'well played' } } as any, quiet);
  expect(quiet.body).toEqual(expect.objectContaining({ success: true, message_withheld: true }));
  const open = res();
  await sendGift({ userId: FAN, body: { receiverId: ADDED, giftId: 'gold_trophy', message: 'well played' } } as any, open);
  expect(open.body.message_withheld).toBeUndefined();
  expect(sent.map((a) => a.p_message)).toEqual([null, 'well played']);
});

test('the chat says it is a casual match’s (the app offers Leave there)', async () => {
  db.t('chat_participants').push({ id: 'c9', chat_id: C, user_id: ADDED, role: 'member', left_at: null, removed_by: null });
  const r = res();
  await getChat({ userId: ADDED, params: { id: C } } as any, r);
  expect(r.body.chat).toEqual(expect.objectContaining({ match_id: M, match_casual: true }));
});
