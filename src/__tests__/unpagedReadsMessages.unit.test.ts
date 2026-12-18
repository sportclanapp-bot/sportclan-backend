/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): chats (Oct 2026: a group chat has no member cap) and a user's
 * chat list. The fake database answers 1000 rows a request, as PostgREST does; each test puts the deciding row past
 * the 1000th. Test names carry the read's id (UR-nnn): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: jest.fn(async () => undefined),
  notifyUser: jest.fn(async () => undefined),
  notifyUnlessBlocked: jest.fn(async () => undefined),
  sendPushToUsers: jest.fn(async () => undefined),
}));

// eslint-disable-next-line import/first
import { listChats, getChat, getOrCreateDM, addMember, getMessages, batchMarkRead, markAsRead, getGroupMembers } from '../controllers/messages.controller';

const U = '00000000-0000-4000-8000-0000000e0001';
const O = '00000000-0000-4000-8000-0000000e0002';
const G = '00000000-0000-4000-8000-0000000a0001'; // a big group
const D = '00000000-0000-4000-8000-0000000a0002'; // a DM
const MSG = '00000000-0000-4000-8000-0000000b0001';
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb(seed, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const member = (chat: string, user: string, extra: Record<string, any> = {}) => ({ id: `cp-${chat}-${user}`, chat_id: chat, user_id: user, role: 'member', left_at: null, joined_at: '2026-01-01', user: { id: user, name: user }, ...extra });
const bigGroup = () => [member(G, U, { role: 'admin' }), ...many(N, (i) => member(G, uid('u', i)))];
const chatId = (i: number) => `00000000-0000-4000-8000-${String(900000000000 + i)}`;

test('UR-057 the chat list shows all 1,100 people of a big group', async () => {
  db({ chats: [{ id: G, is_group: true, name: 'Club', deleted_at: null, created_at: '2026-01-01', last_message_at: '2026-01-02' }], chat_participants: bigGroup(), messages: [], user_blocks: [], users: [] });
  const res = mockRes();
  await listChats(req(U), res);
  const chat = (res.body.chats ?? res.body.data)[0];
  expect(chat.participants).toHaveLength(N + 1);
});

test('UR-058 a chat\'s page lists all 1,100 people', async () => {
  db({ chats: [{ id: G, is_group: true, name: 'Club', deleted_at: null }], chat_participants: bigGroup(), tournaments: [], matches: [] });
  const res = mockRes();
  await getChat(req(U, { id: G }), res);
  const chat = res.body.chat ?? res.body.data;
  expect(chat.participants).toHaveLength(N + 1);
});

test('UR-059 opening a DM finds the one in my 1,100th chat, not a new one', async () => {
  db({
    chats: [...many(N - 1, (i) => ({ id: chatId(i), is_group: true, deleted_at: null })), { id: D, is_group: false, deleted_at: null }],
    chat_participants: [...many(N - 1, (i) => member(chatId(i), U)), member(D, U), member(D, O)],
    users: [{ id: O, deleted_at: null }], user_blocks: [],
  });
  const res = mockRes();
  await getOrCreateDM(req(U, {}, { user_id: O }), res);
  expect((res.body.chat ?? res.body.data).id).toBe(D);
});

test('UR-060 opening a DM finds the one in their 1,100th chat, not a new one', async () => {
  db({
    chats: [...many(N - 1, (i) => ({ id: chatId(i), is_group: true, deleted_at: null })), { id: D, is_group: false, deleted_at: null }],
    chat_participants: [member(D, U), ...many(N - 1, (i) => member(chatId(i), O)), member(D, O)],
    users: [{ id: O, deleted_at: null }], user_blocks: [],
  });
  const res = mockRes();
  await getOrCreateDM(req(U, {}, { user_id: O }), res);
  expect((res.body.chat ?? res.body.data).id).toBe(D);
});

test('UR-061 adding someone is refused when they blocked the group\'s 1,100th member', async () => {
  db({
    chats: [{ id: G, is_group: true, name: 'Club', deleted_at: null }],
    chat_participants: bigGroup(),
    users: [{ id: O, deleted_at: null }],
    user_blocks: [{ id: 'b1', blocker_id: O, blocked_id: lastOf('u') }],
    tournaments: [], matches: [],
  });
  const res = mockRes();
  await addMember(req(U, { id: G }, { user_id: O }), res);
  expect(res.body.code).toBe('USER_NEEDS_PARENT_APPROVAL'); // integration/next: p5-sec3 N10-6 — a captain's add / approval refused for a block reads as CANT_ADD_YET (no block oracle); limits are off here, so the block is the only reason
});

test('UR-062 "typing…" shows all 1,100 people typing', async () => {
  const soon = new Date(Date.now() + 60_000).toISOString();
  db({ chats: [{ id: G, is_group: true, deleted_at: null }], chat_participants: [member(G, U), ...many(N, (i) => member(G, uid('u', i), { typing_until: soon }))], messages: [], user_blocks: [] });
  const res = mockRes();
  await getMessages(req(U, { id: G }), res);
  expect(res.body.typing).toHaveLength(N);
});

test('UR-063 read receipts reach a message in my 1,100th chat', async () => {
  db({
    chat_participants: many(N, (i) => member(chatId(i), U)),
    messages: [{ id: MSG, chat_id: chatId(LAST), sender_id: O, read_by: [] }],
    user_blocks: [],
  });
  const res = mockRes();
  await batchMarkRead(req(U, {}, { messageIds: [MSG] }), res);
  expect(res.body.updated).toBe(1);
});

test('UR-064 no read receipt into a DM with someone I blocked, though a 1,100-member group comes first', async () => {
  db({
    chat_participants: [member(G, U), member(D, U), ...many(N, (i) => member(G, uid('u', i))), member(D, O)],
    messages: [{ id: MSG, chat_id: D, sender_id: O, read_by: [] }],
    user_blocks: [{ id: 'b1', blocker_id: U, blocked_id: O }],
  });
  const res = mockRes();
  await batchMarkRead(req(U, {}, { messageIds: [MSG] }), res);
  expect(res.body.updated).toBe(0);
});

test('UR-065 opening a chat marks all 1,100 unread messages read', async () => {
  db({ chats: [{ id: G, is_group: true, deleted_at: null }], chat_participants: [member(G, U)], messages: many(N, (i) => ({ id: uid('msg', i), chat_id: G, sender_id: O, read_by: [], delivered_to: [] })), user_blocks: [] });
  const res = mockRes();
  await markAsRead(req(U, { id: G }), res);
  expect(mockDb.tables.messages.filter((m) => (m.read_by as string[]).includes(U))).toHaveLength(N);
});

test('UR-066 a group\'s member list has all 1,100 members', async () => {
  db({ chats: [{ id: G, is_group: true, deleted_at: null }], chat_participants: bigGroup(), users: [] });
  const res = mockRes();
  await getGroupMembers(req(U, { id: G }), res);
  const list = res.body.members ?? res.body.data ?? res.body;
  expect(list).toHaveLength(N + 1);
});
