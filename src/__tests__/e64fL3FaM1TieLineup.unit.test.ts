/**
 * E64 final L3 FA-M1 (lead's choice, 1 Dec 2026): the pad scores a team tie on its plain match line-up when no order is
 * given, but the start check counted only order rows — a badminton team event with 6 a side in its line-up and no
 * order was refused at its first point as having "no line-up", and adding players to the line-up never helped. A tie
 * side with no order now counts its plain line-up (not subs); with nothing at all it is refused in order words, and
 * the refusal says which screen sets it (lineup: 'order' for a tie, 'lineup' otherwise).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
let mockSlug = 'badminton';
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug, is_active: true })) }));
// eslint-disable-next-line import/first
import { lineupToStartProblem } from '../controllers/squads.controller';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const TA = id(10); const TB = id(11);
const players = (side: 'A' | 'B', n: number, from: number, role: string | null = null) => Array.from({ length: n }, (_, i) => ({ id: id(5000 + from + i), match_id: M, user_id: id(from + i), team_side: side, role }));
const fixture = (rules: object | null) => ({ id: M, status: 'scheduled', tournament_id: T, sport_id: 's1', rules, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null });
const seed = (parts: object[], rules: object | null = { rubbers: 5 }) => {
  db = fakeDb({
    tournaments: [{ id: T, settings: { v: 1, minPlayers: 4 }, entry_kind: 'team', parent_id: null }],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    match_participants: parts, matches: [{ ...fixture(rules), tie_toss: null }],
  });
  return fixture(rules);
};

beforeEach(() => { mockSlug = 'badminton'; });

test('a tie with no order and 6 a side in its match line-up can start', async () => {
  const f = seed([...players('A', 6, 100), ...players('B', 6, 200)]);
  expect(await lineupToStartProblem(f)).toBeNull();
});

test('a tie side with no order and a short line-up (subs don\'t count) is refused on its line-up', async () => {
  const f = seed([...players('A', 6, 100), ...players('B', 3, 200), ...players('B', 2, 300, 'sub')]);
  const p = await lineupToStartProblem(f);
  expect(p).toEqual({ error: 'Tigers has 3 players in the line-up — this tournament needs at least 4 a side. Add players before scoring.', code: 'TOO_FEW_PLAYERS', lineup: 'order' });
});

test('a tie side with nothing at all: refused in order words, pointing at the order', async () => {
  const f = seed(players('A', 6, 100));
  expect(await lineupToStartProblem(f)).toEqual({ error: 'Tigers hasn’t given its order yet. This tournament needs at least 4 players a side. Set the order before scoring.', code: 'TOO_FEW_PLAYERS', lineup: 'order' });
});

test('a match (not a tie) points at the line-up', async () => {
  mockSlug = 'football';
  const f = seed(players('A', 6, 100), null);
  expect(await lineupToStartProblem(f)).toEqual({ error: 'Tigers has no line-up yet. This tournament needs at least 4 players a side. Set the line-up before scoring.', code: 'TOO_FEW_PLAYERS', lineup: 'lineup' });
});
