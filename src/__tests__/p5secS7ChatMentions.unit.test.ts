/**
 * Phase 5 security S-7: an @username in a chat message notified that username's owner whoever they were — not in the
 * chat, or someone who had blocked the sender — as often as the sender liked. Only the chat's current members are
 * notified now, nobody blocked either way, and each person once a message. (Same Supabase stand-in as phase4K2Messages.)
 */
type Q = string[];
let mockLog: Q[] = [];
let mockNext: (q: Q) => { data?: unknown; error?: unknown; count?: number } = () => ({ data: null, error: null });
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    const q: string[] = [`from:${t}`];
    mockLog.push(q);
    const chain: any = {};
    for (const m of ['select', 'in', 'not', 'eq', 'neq', 'is', 'limit', 'maybeSingle', 'single', 'update', 'delete', 'order', 'or', 'range', 'gt', 'gte', 'lt', 'upsert']) {
      chain[m] = jest.fn((...a: unknown[]) => { q.push(`${m}:${JSON.stringify(a)}`); return chain; });
    }
    chain.insert = jest.fn((row: unknown) => { q.push(`insert:${JSON.stringify(row)}`); return chain; });
    chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      try { return Promise.resolve(ok({ data: null, error: null, ...mockNext(q) })); } catch (e) { return bad ? bad(e) : Promise.reject(e); }
    };
    return chain;
  };
  return { supabase: { from: jest.fn(start), rpc: jest.fn(async () => ({ data: null, error: null })) } };
});
let mockMember = true;
jest.mock('../utils/chatMembership', () => ({
  isActiveMember: jest.fn(async () => mockMember),
  activeMembership: jest.fn(async () => (mockMember ? { role: 'admin' } : null)),
  joinChat: jest.fn(async () => undefined),
  leaveChat: jest.fn(async () => { mockLog.push(['leaveChat']); }),
  softDeleteChat: jest.fn(async () => { mockLog.push(['softDeleteChat']); }),
}));
let mockBlocked = new Set<string>();
let mockBlockedPair = false;
jest.mock('../utils/blocks', () => ({
  ...jest.requireActual('../utils/blocks'),
  blockedUserIds: jest.fn(async () => mockBlocked),
  isBlockedBetween: jest.fn(async () => mockBlockedPair),
}));
jest.mock('../utils/activeUser', () => ({ ...jest.requireActual('../utils/activeUser'), deletedIdSet: jest.fn(async () => new Set()) }));
jest.mock('../utils/chatPush', () => ({ ...jest.requireActual('../utils/chatPush'), pushChatMessage: jest.fn() }));
jest.mock('../utils/tagPrivacy', () => ({ taggableBy: jest.fn(async (_a: string, ids: string[]) => ids) }));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn(), sendPushToUsers: jest.fn() }));
jest.mock('../utils/testContent', () => ({ testUserIdSet: jest.fn(async () => new Set()), hideTestFor: jest.fn(async () => false), excludeTest: (q: unknown) => q }));

// eslint-disable-next-line import/first
import * as msgs from '../controllers/messages.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const CHAT = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const OUTSIDER = '55555555-5555-4555-8555-555555555555';
const BLOCKER = '66666666-6666-4666-8666-666666666666';
const MSG = '44444444-4444-4444-8444-444444444444';
const res = () => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), set: jest.fn(), on: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const flush = () => new Promise((r) => setTimeout(r, 0));
const notified = () => mockLog.filter((q) => q[0] === 'from:notifications' && q.some((c) => c.startsWith('insert:')))
  .map((q) => (JSON.parse(q.find((c) => c.startsWith('insert:'))!.slice(7)) as { user_id: string }).user_id);

beforeEach(() => {
  mockLog = [];
  mockBlocked = new Set([BLOCKER]);
  mockNext = (q) => {
    if (q[0] === 'from:messages' && q.some((c) => c.startsWith('insert:'))) return { data: { id: MSG, sender: { name: 'Dipak' } } };
    if (q[0] === 'from:users' && q.some((c) => c.startsWith('in:["username"'))) {
      return { data: [{ id: MEMBER, username: 'member' }, { id: OUTSIDER, username: 'outsider' }, { id: BLOCKER, username: 'blocker' }] };
    }
    if (q[0] === 'from:chat_participants' && q.some((c) => c.startsWith('in:["user_id"'))) return { data: [{ user_id: MEMBER }, { user_id: BLOCKER }] };
    return { data: null };
  };
});

test('only a member who is not blocked is notified', async () => {
  const r = res();
  await msgs.sendMessage({ userId: ME, params: { id: CHAT }, query: {}, headers: {}, body: { text: 'hi @member @outsider @blocker @member @MEMBER' } } as any, r);
  await flush();
  expect(r.statusCode).toBe(201);
  expect(notified()).toEqual([MEMBER]);
});
