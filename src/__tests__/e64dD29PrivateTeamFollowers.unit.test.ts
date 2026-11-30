/**
 * E64 decisions D-29.1 (L3 G7 F-023-1): a private team's results and "Through to…" notices reached people who are
 * no longer allowed to see the team — someone who followed while it was public, a member who followed and then
 * left or was removed. Checked when sending now (teamFollowerIds, used by resultFollowerIds and tellTeam): a
 * private team is heard only by its current members; a public team by every follower, member or not. The follow
 * row is never touched. Every row is read, past 1000.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `e64d2910-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const PUB = id(1); const PRIV = id(2); const T = id(3);
const FAN = id(10); const MEMBER = id(11); const LEFT = id(12); const PUBFAN = id(13);
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { teamFollowerIds, resultFollowerIds } from '../utils/follows';

const f = (n: number, team: string, user: string, gone: string | null = null) => ({ id: `f${String(n).padStart(6, '0')}`, team_id: team, user_id: user, unfollowed_at: gone });
function seed(extra: Record<string, any[]> = {}, opts: { maxRows?: number } = {}) {
  db = fakeDb({
    teams: [{ id: PUB, name: 'Undri United', is_public: true }, { id: PRIV, name: 'Kharadi Knights', is_public: false }],
    // LEFT was a member of the private team (followed then left: no member row any more).
    team_members: [{ id: 'm1', team_id: PRIV, user_id: MEMBER }, { id: 'm2', team_id: PUB, user_id: LEFT }],
    team_followers: [f(1, PRIV, FAN), f(2, PRIV, MEMBER), f(3, PRIV, LEFT), f(4, PUB, PUBFAN), f(5, PUB, FAN)],
    tournament_followers: [], tournaments: [{ id: T, parent_id: null }],
    ...extra,
  }, opts);
}

test('a private team: only its current members among the followers', async () => {
  seed();
  expect(await teamFollowerIds([PRIV])).toEqual([MEMBER]);
});
test('a public team: every follower, member or not', async () => {
  seed();
  expect((await teamFollowerIds([PUB])).sort()).toEqual([FAN, PUBFAN].sort());
});
test('a member who left a public team keeps following it (anyone may follow a public team)', async () => {
  seed({ team_followers: [f(1, PUB, LEFT)], team_members: [] });
  expect(await teamFollowerIds([PUB])).toEqual([LEFT]);
});
test('both sides of a match, one private: the result audience leaves out the private side\'s outsiders', async () => {
  seed();
  const got = await resultFollowerIds({ tournament_id: T, team_a_id: PUB, team_b_id: PRIV });
  expect(got.sort()).toEqual([FAN, PUBFAN, MEMBER].sort()); // FAN still hears through the public team
  expect(got).not.toContain(LEFT);
});
test('the follow rows are left as they were (nothing written)', async () => {
  seed();
  await teamFollowerIds([PRIV, PUB]);
  expect(db.log.filter((l) => l.op !== 'select')).toEqual([]);
  expect(db.t('team_followers').every((r) => r.unfollowed_at === null)).toBe(true);
});
test('past 1000 rows: a private team with 1,500 followers, 1,200 of them members — those 1,200, no more', async () => {
  const users = Array.from({ length: 1500 }, (_, i) => `u${String(i).padStart(5, '0')}`);
  seed({
    team_followers: users.map((u, i) => f(i, PRIV, u)),
    team_members: users.slice(0, 1200).map((u, i) => ({ id: `m${String(i).padStart(6, '0')}`, team_id: PRIV, user_id: u })),
  }, { maxRows: 1000 });
  const got = await teamFollowerIds([PRIV]);
  expect(got).toHaveLength(1200);
  expect(new Set(got)).toEqual(new Set(users.slice(0, 1200)));
});
