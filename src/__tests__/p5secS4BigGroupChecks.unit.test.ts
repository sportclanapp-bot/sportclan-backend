/**
 * Phase 5 security S-4: making a group with a few hundred people skipped the block, "who can message you" and
 * PD-5 minor checks. Each read put the whole id list in one `.in()` — past the gateway's URL limit — and a failed
 * read was taken as "nothing found". Here the stand-in fails any `.in()` longer than the gateway allows.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn() }));
// eslint-disable-next-line import/first
import { createGroup } from '../controllers/messages.controller';
// eslint-disable-next-line import/first
import { limitedAmong } from '../utils/parentalConsent';

const GATEWAY_MAX_IDS = 200; // a few hundred uuids is past the URL limit
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = uid(999999);
const MEMBERS = Array.from({ length: 300 }, (_, i) => uid(i + 1));
const BLOCKER = MEMBERS[250]!;
const PRIVATE = MEMBERS[260]!;
const MINOR = MEMBERS[270]!;

let scenario: 'block' | 'privacy' | 'none' = 'none';
const inArgs = (q: string[], col: string): string[] | null => {
  const c = q.find((x) => x.startsWith(`in:["${col}"`));
  return c ? (JSON.parse(c.slice(3)) as [string, string[]])[1] : null;
};

beforeEach(() => {
  mock.log.length = 0;
  mock.next = (q) => {
    for (const c of q) if (c.startsWith('in:') && (JSON.parse(c.slice(3)) as [string, string[]])[1].length > GATEWAY_MAX_IDS) return { data: null, error: { code: 'URL_TOO_LONG' } };
    if (q[0] === 'from:users') {
      const ids = inArgs(q, 'id') ?? [];
      return { data: ids.map((id) => ({ id, name: 'P', message_privacy: scenario === 'privacy' && id === PRIVATE ? 'nobody' : 'everyone', dob: id === MINOR ? '2015-01-01' : '1990-01-01' })) };
    }
    if (q[0] === 'from:user_blocks') {
      const by = inArgs(q, 'blocker_id') ?? [];
      return { data: scenario === 'block' && by.includes(BLOCKER) ? [{ id: 'b1', blocked_id: ME }] : [] };
    }
    if (q[0] === 'from:parental_consents') return { data: [] };
    if (q[0] === 'from:chats') return { data: { id: 'chat-1' } };
    return { data: [] };
  };
});

const make = async () => {
  const r = res();
  await createGroup({ userId: ME, body: { name: 'Team talk', member_ids: MEMBERS } } as any, r);
  return r;
};

test('a member who blocked the creator stops a 300-person group', async () => {
  scenario = 'block';
  const r = await make();
  expect(r.statusCode).toBe(403);
  expect(r.body.code).toBe('USER_NEEDS_PARENT_APPROVAL'); // re-audit round 10 N10-6: no word of a block
  expect(mock.log.some((q) => q[0] === 'from:chats')).toBe(false);
});

test('a member who takes messages from nobody stops a 300-person group', async () => {
  scenario = 'privacy';
  const r = await make();
  expect(r.statusCode).toBe(403);
  expect(r.body.code).toBe('MESSAGE_PRIVACY');
});

test('with nothing in the way the group is made', async () => {
  scenario = 'none';
  const r = await make();
  expect(r.statusCode).toBe(201);
});

test('PD-5: a limited minor among 300 people is found', async () => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  try {
    expect([...(await limitedAmong(MEMBERS))]).toEqual([MINOR]);
  } finally {
    delete process.env.PARENT_APPROVAL_ENFORCED;
  }
});
