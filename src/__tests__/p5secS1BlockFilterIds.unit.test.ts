/**
 * Phase 5 security review · S-1: isBlockedBetween put both ids into a PostgREST `.or()` filter STRING.
 * Several callers pass an id straight from the request body (kudos toUserId, invite receiver_id, match
 * opponent_id), so a crafted value with commas / parentheses rewrote the filter. A value that isn't a
 * uuid is never a user: no query is built for it.
 */
import { mock } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
// eslint-disable-next-line import/first
import { isBlockedBetween } from '../utils/blocks';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  mock.log.length = 0;
  mock.next = (q) => (q[0] === 'from:user_blocks' ? { data: { id: 'b1' } } : { data: null });
});

test('a crafted id never reaches the .or() filter string', async () => {
  const crafted = `${B}),and(blocker_id.is.null`;
  expect(await isBlockedBetween(A, crafted)).toBe(false);
  expect(await isBlockedBetween(crafted, A)).toBe(false);
  expect(mock.log.filter((q) => q[0] === 'from:user_blocks')).toHaveLength(0);
});

test('real ids are still checked (a block is found)', async () => {
  expect(await isBlockedBetween(A, B)).toBe(true);
  const q = mock.log.find((x) => x[0] === 'from:user_blocks')!;
  expect(q.some((c) => c.startsWith('or:') && c.includes(A) && c.includes(B))).toBe(true);
});
