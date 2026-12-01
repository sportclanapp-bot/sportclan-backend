/**
 * E64 final L3 FA-S2: with no line-up, a hub result counted the team's members, not the tournament squad the
 * team registered — Lions with 15 members and a squad of 4 (fewest players 6) went in with no question and no log.
 * The squad counts when there is one, else the members.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football', is_active: true })) }));
// eslint-disable-next-line import/first
import { shortSidesForResult } from '../controllers/squads.controller';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const TA = id(10); const TB = id(11);
const fixture = { id: M, status: 'scheduled', tournament_id: T, sport_id: 's1', rules: null, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null };
const members = (team: string, n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: id(7_000_000 + from + i), team_id: team, user_id: id(from + i), role: 'player' }));
const users = (n: number, from: number, deleted = false) => Array.from({ length: n }, (_, i) => ({ id: id(from + i), name: `P${from + i}`, deleted_at: deleted ? '2026-11-01T00:00:00Z' : null }));
const seed = (o: { members: object[]; users: object[]; squad?: object[]; maxRows?: number }) => {
  db = fakeDb({
    tournaments: [{ id: T, settings: { v: 1, minPlayers: 6 }, entry_kind: 'team', parent_id: null }],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: o.members, users: o.users, tournament_squads: o.squad ?? [],
    match_participants: [], matches: [{ ...fixture, tie_toss: null }],
  }, o.maxRows ? { maxRows: o.maxRows } : {});
};

test('Lions: 15 members but a tournament squad of 4 → short (4 of 6)', async () => {
  seed({
    members: [...members(TA, 15, 100), ...members(TB, 6, 200)], users: [...users(15, 100), ...users(6, 200)],
    squad: Array.from({ length: 4 }, (_, i) => ({ id: id(9000 + i), tournament_id: T, team_id: TA, user_id: id(100 + i), guest_name: null, jersey_number: null, removed_at: null, created_at: `2026-11-0${i + 1}T00:00:00Z` })),
  });
  expect(await shortSidesForResult(fixture)).toEqual({ min: 6, short: [{ side: 'A', name: 'Lions', count: 4, need: 6 }] });
});
