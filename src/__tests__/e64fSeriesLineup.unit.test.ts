/**
 * E64 final F-a follow-up (lead, 1 Dec 2026, found by tournament_play row 7): a best-of-3 SERIES final (rules.tie with
 * series: true — the same two line-ups play every game) was counted as a team tie's rubber order, so a 6-a-side
 * line-up read as "no line-up yet … at least 3 players" and the final's first ball was refused. A series counts its
 * line-up, as any match does; a rubber tie still counts its order (F-44).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket', is_active: true })) }));
// eslint-disable-next-line import/first
import { lineupToStartProblem } from '../controllers/squads.controller';
// eslint-disable-next-line import/first
import { seriesSpec } from '../utils/tieCore';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const TA = id(10); const TB = id(11);
const players = (side: 'A' | 'B', n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: id(5000 + from + i), match_id: M, user_id: id(from + i), team_side: side, role: null }));
const fixture = { id: M, status: 'scheduled', tournament_id: T, sport_id: 's1', rules: { v: 1, style: 'limited', overs: 3, tie: seriesSpec(3) }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null };
const seed = (parts: object[]) => {
  db = fakeDb({
    tournaments: [{ id: T, settings: { v: 1, minPlayers: 6 }, entry_kind: 'team', parent_id: null }],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    match_participants: parts, matches: [{ ...fixture, tie_toss: null }],
  });
};

test('a best-of-3 series final with 6 a side in its line-up can start', async () => {
  seed([...players('A', 6, 100), ...players('B', 6, 200)]);
  expect(await lineupToStartProblem(fixture)).toBeNull();
});

test('a series final with a side below the fewest players is refused on its line-up count (6, not the 3 games)', async () => {
  seed([...players('A', 6, 100), ...players('B', 4, 200)]);
  const p = await lineupToStartProblem(fixture);
  expect(p?.code).toBe('TOO_FEW_PLAYERS');
  expect(p?.error).toMatch(/^Tigers has 4 players in the line-up/);
  expect(p?.error).toMatch(/at least 6 a side/);
});
