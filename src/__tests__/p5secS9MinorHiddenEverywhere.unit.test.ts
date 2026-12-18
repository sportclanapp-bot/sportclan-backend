/**
 * Phase 5 security S-9: PD-5 (A-5) says an under-18 account waiting for a parent's approval has no public profile
 * and isn't findable. getUserById and the people searches said so; the profile's parts didn't — its card, followers /
 * following, sport profile, heatmap, ratings, badges, kudos, honours (all behind targetUserHidden), and the @mention
 * picker still showed the child to anyone. Only while PARENT_APPROVAL_ENFORCED=on.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { targetUserHidden } from '../utils/blocks';
// eslint-disable-next-line import/first
import { getUserCard } from '../controllers/users.controller';
// eslint-disable-next-line import/first
import { searchMentions } from '../controllers/community.controller';
// eslint-disable-next-line import/first
import { clearConsentCache, indiaToday } from '../utils/parentalConsent';

const VIEWER = '11111111-1111-4111-8111-111111111111';
const CHILD = '22222222-2222-4222-8222-222222222222';
const ADULT = '33333333-3333-4333-8333-333333333333';
const t = indiaToday();
const dobOf: Record<string, string> = { [CHILD]: `${Number(t.slice(0, 4)) - 14}${t.slice(4)}`, [ADULT]: '1990-01-01', [VIEWER]: '1990-01-01' };
const row = (id: string) => ({ id, name: id === CHILD ? 'Kiran' : 'Kiran Rao', username: id === CHILD ? 'kiran' : 'kiranrao', profile_picture_url: null, discoverability: 'everyone', tag_privacy: 'everyone', last_active_at: null, dob: dobOf[id] });

beforeEach(() => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  clearConsentCache();
  mock.log.length = 0;
  mock.next = (q) => {
    if (q[0] === 'from:users') {
      const one = q.find((c) => c.startsWith('eq:["id"'));
      if (one) return { data: row(JSON.parse(one.slice(3))[1]) };
      const ids = q.find((c) => c.startsWith('in:["id"'));
      if (ids) return { data: (JSON.parse(ids.slice(3))[1] as string[]).map(row) };
      return { data: [row(CHILD), row(ADULT)] }; // the mention search
    }
    if (q[0] === 'from:parental_consents') return { data: [] }; // nobody approved yet
    if (q[0] === 'from:user_blocks') return { data: q.some((c) => c.startsWith('maybeSingle')) ? null : [] }; // no blocks
    return { data: [] };
  };
});
afterEach(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });

test('every profile part (targetUserHidden) hides the waiting child from others, not from the child', async () => {
  expect(await targetUserHidden(CHILD, VIEWER)).toBe(true);
  expect(await targetUserHidden(CHILD, CHILD)).toBe(false);
  expect(await targetUserHidden(ADULT, VIEWER)).toBe(false);
});

test('the profile card is not found for others', async () => {
  const r = res();
  await getUserCard({ userId: VIEWER, params: { id: CHILD } } as any, r);
  expect(r.statusCode).toBe(404);
  const own = res();
  await getUserCard({ userId: CHILD, params: { id: CHILD } } as any, own);
  expect(own.statusCode).toBe(200);
});

test('the @mention picker leaves the child out', async () => {
  const r = res();
  await searchMentions({ userId: VIEWER, query: { q: 'kiran' } } as any, r);
  const ids = ((r.body.data ?? r.body.candidates) as Array<{ id: string }>).map((u) => u.id);
  expect(ids).toEqual([ADULT]);
});

test('with the limits off nothing changes', async () => {
  delete process.env.PARENT_APPROVAL_ENFORCED;
  expect(await targetUserHidden(CHILD, VIEWER)).toBe(false);
});
