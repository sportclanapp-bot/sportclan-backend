/**
 * Voided-live (b) · VL-025 / P11 / 036 / 037 / 038: a voided match counts in no player or team figure —
 * a cricket career (abandoned matches with a ball bowled), the activity heatmap, the advanced stats
 * (ranked universe; a match voided after the history was read), the team insights.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
let db = fakeDb();
let slug = 'cricket';
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportId', () => ({ resolveSportId: jest.fn(async () => 's') }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's', slug })) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), targetUserHidden: jest.fn(async () => false), blockedUserIds: jest.fn(async () => []) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { getSportProfile, getActivityHeatmap } from '../controllers/users.controller';
// eslint-disable-next-line import/first
import { getAdvancedStats, getTeamInsights } from '../controllers/advancedStats.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const T = '22222222-2222-4222-8222-222222222222';
const call = async (fn: any, req: object) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), set: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: ME, params: {}, query: {}, body: {}, headers: {}, header: () => undefined, ...req } as any, r);
  return r;
};

test('VL-025: a voided abandoned cricket match (a ball bowled) adds no career runs', async () => {
  slug = 'cricket';
  const ab = (id: string, voided_at: string | null) => ({ match_id: id, user_id: ME, match: { id, voided_at, sport_id: 's', status: 'abandoned', players: { [ME]: { balls: 6 } } } });
  db = fakeDb({
    users: [{ id: ME, city_id: null }], user_sport_profiles: [{ user_id: ME, sport_id: 's', rating: 1200, matches_played: 1 }],
    match_participants: [
      { match_id: 'c1', user_id: ME, match: { id: 'c1', voided_at: null, sport_id: 's', status: 'completed', attributed_user_ids: null } },
      ab('a1', null), ab('a2', V),
    ],
    innings_stats: [{ match_id: 'c1', user_id: ME, runs: 10 }, { match_id: 'a1', user_id: ME, runs: 5 }, { match_id: 'a2', user_id: ME, runs: 40 }],
  });
  const r = await call(getSportProfile, { params: { id: ME, sportId: 's' } });
  expect(r.body.profile.sportStats.total_runs).toBe(15);
});

test('VL-P11: the heatmap’s own check drops a voided match the read let through', async () => {
  const today = new Date().toISOString();
  const pm = (id: string, voided_at: string | null) => ({ user_id: ME, team_side: 'A', match: { id, status: 'completed', completed_at: today, team_a_id: T, team_b_id: 'X', tournament_id: null, winner_team_id: T, voided_at } });
  db = fakeDb({ users: [{ id: ME }], match_participants: [pm('g', null), pm('v', V)] });
  // the second guard: the database read's voided filter left out, as if a row slipped through it
  const from = db.client.from;
  (db.client as any).from = (n: string) => { const b: any = from(n); const is = b.is; b.is = (c: string, v: null) => (c === 'match.voided_at' ? b : is(c, v)); return b; };
  const r = await call(getActivityHeatmap, { params: { id: ME } });
  const cells = (r.body.heatmap as Array<{ matches: number; wins: number }>).filter((c) => c.matches > 0);
  expect(cells).toEqual([expect.objectContaining({ matches: 1, wins: 1 })]);
});

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
/** Ranked history, each match +10; `embedVoided` = what the history read sees, `rowVoided` = the match row now. */
const adv = (embedVoided: boolean[], rowVoided: boolean[]) => {
  const ids = embedVoided.map((_, i) => uuid(i + 1));
  db = fakeDb({
    users: [{ id: ME, deleted_at: null }], user_sport_profiles: [{ user_id: ME, sport_id: 's', rating: 1230 }],
    matches: ids.map((id, i) => ({ id, team_a_id: null, team_b_id: null, team_a_name: null, team_b_name: null, winner_team_id: null, winner_side: 'B', scheduled_at: '2026-11-03T10:00:00Z', format: 'singles', city_id: null, voided_at: rowVoided[i] ? V : null })),
    rating_history: ids.map((id, i) => ({ id: uuid(5000 + i), user_id: ME, sport_id: 's', match_id: id, old_rating: 1200 + 10 * i, new_rating: 1210 + 10 * i, delta: 10,
      created_at: new Date(Date.UTC(2026, 10, 3, 10, i)).toISOString(), match: { id, voided_at: embedVoided[i] ? V : null } })),
    match_participants: ids.map((id) => ({ match_id: id, user_id: ME, team_side: 'A' })),
  });
};
test('VL-036: a voided match is out of the ranked universe (trajectory)', async () => {
  slug = 'table-tennis';
  adv([false, true, false], [false, true, false]);
  const r = await call(getAdvancedStats, { query: { sport_id: 'table-tennis' } });
  expect(r.body.rankedMatches).toBe(2);
});
test('VL-037: a match voided after the history was read gives no result from its row (winner B, my side A)', async () => {
  slug = 'table-tennis';
  adv([false, false, false, false, false, false], [false, false, false, false, false, true]);
  const r = await call(getAdvancedStats, { query: { sport_id: 'table-tennis' } });
  // matches 1–5 read as losses (winner_side B); the voided 6th falls back to its +10 rating change: a win
  expect([r.body.form.wins, r.body.form.losses, r.body.form.streak.type]).toEqual([1, 5, 'W']);
});

test('VL-038: a voided match is not in the team insights', async () => {
  const m = (id: string, w: string, voided_at: string | null) => ({ id, team_a_id: T, team_b_id: 'X', team_a_name: 'Lions', team_b_name: 'Rivals', tournament_id: null,
    winner_team_id: w, status: 'completed', voided_at, scheduled_at: `2026-10-0${id}T10:00:00Z` });
  db = fakeDb({ teams: [{ id: T, name: 'Lions', sport_id: 's' }], team_members: [{ team_id: T, user_id: ME, role: 'member' }], matches: [m('1', T, null), m('2', 'X', V)] });
  const r = await call(getTeamInsights, { params: { id: T } });
  expect([r.body.played, r.body.record.wins, r.body.record.losses]).toEqual([1, 1, 0]);
});
