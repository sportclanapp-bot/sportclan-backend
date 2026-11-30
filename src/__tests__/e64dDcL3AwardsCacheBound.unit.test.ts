/**
 * E64 decisions · L3 DC-6: the in-memory copies of older tournaments' computed awards (nothing stored on them)
 * were never let go — every completed tournament any profile touched stayed for the life of the process. The
 * copies are kept for a bounded number of tournaments now (the oldest leaves first) and for a few hours.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const mockLoad = jest.fn(async (_id: string) => ({ slug: 'cricket', boards: [{ stat: 'player_of_tournament', rows: [{ user_id: '11111111-1111-4111-8111-111111111111', name: 'A', team_name: null, value: 1 }] }], played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null }));
jest.mock('../controllers/features.controller', () => ({ loadLeaders: (id: string) => mockLoad(id) }));
// eslint-disable-next-line import/first
import * as honours from '../controllers/honours.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const KEPT = (honours as unknown as { COMPUTED_AWARDS_KEPT?: number }).COMPUTED_AWARDS_KEPT ?? 2000;
const tid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const seed = (n: number) => {
  db = fakeDb({
    tournaments: Array.from({ length: n }, (_, i) => ({ id: tid(i), name: `Cup ${i}`, status: 'completed', settings: { v: 1 }, is_parent: false, end_date: '2026-01-01' })),
    tournament_squads: Array.from({ length: n }, (_, i) => ({ id: `sq${String(i).padStart(6, '0')}`, tournament_id: tid(i), user_id: ME, removed_at: null })),
    team_members: [], tournament_entries: [],
  }, { maxRows: 1000 });
};
beforeEach(() => { (honours as unknown as { forgetComputedAwards?: () => void }).forgetComputedAwards?.(); mockLoad.mockClear(); });

test('more tournaments than are kept: the oldest copies are let go (worked out again on the next view)', async () => {
  seed(KEPT + 5);
  expect(await honours.awardHonoursOfUser(ME)).toHaveLength(KEPT + 5); // every one listed — the bound is on memory, not on the list
  expect(mockLoad).toHaveBeenCalledTimes(KEPT + 5);
  mockLoad.mockClear();
  expect(await honours.awardHonoursOfUser(ME)).toHaveLength(KEPT + 5);
  expect(mockLoad.mock.calls.length).toBeGreaterThan(0);
});

test('a few tournaments: worked out once, however many views', async () => {
  seed(3);
  await honours.awardHonoursOfUser(ME); await honours.awardHonoursOfUser(ME);
  expect(mockLoad).toHaveBeenCalledTimes(3);
});

test('after the copies expire, worked out again', async () => {
  seed(2);
  const now = Date.now();
  const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
  await honours.awardHonoursOfUser(ME);
  spy.mockReturnValue(now + 7 * 3600_000);
  await honours.awardHonoursOfUser(ME);
  spy.mockRestore();
  expect(mockLoad).toHaveBeenCalledTimes(4);
});
