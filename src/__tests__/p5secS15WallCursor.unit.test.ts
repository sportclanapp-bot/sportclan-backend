/**
 * Phase 5 security S-15: GET /profile-posts checked its cursor with Date.parse, which takes text like
 * "2026 (,author_id.neq.x)" — and the cursor is spliced into a PostgREST .or() filter string. It now uses the
 * community feed's strict parser (a real timestamp, a real uuid).
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn() }));
// eslint-disable-next-line import/first
import { listProfilePosts } from '../controllers/profilePosts.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const AUTHOR = '22222222-2222-4222-8222-222222222222';
const POST = '33333333-3333-4333-8333-333333333333';
beforeEach(() => { mock.log.length = 0; mock.next = () => ({ data: [] }); });
const list = async (cursor: string) => {
  const r = res();
  await listProfilePosts({ userId: ME, query: { user_id: AUTHOR, cursor } } as any, r);
  return r;
};
const orFilters = () => mock.log.flat().filter((c) => c.startsWith('or:'));

test('a cursor carrying filter text is refused before any filter is built', async () => {
  const r = await list(`2026 (,author_id.neq.${ME})|${POST}`);
  expect([r.statusCode, r.body.code]).toEqual([400, 'INVALID_CURSOR']);
  expect(orFilters()).toEqual([]);
});

test('the cursor the wall hands out still pages', async () => {
  const r = await list(`2026-12-12T10:00:00.123+00:00|${POST}`);
  expect(r.statusCode).toBe(200);
  expect(orFilters()).toHaveLength(1);
});
