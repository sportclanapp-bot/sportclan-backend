/**
 * E64 final L3 FA-N3: the short-squad words named one side's need for both — each side's own need now when they
 * differ. FA-N6: the team order endpoints treated a best-of-N series as a rubber tie (a fewest-players check on its
 * games); a series counts its match line-up, as the start check does, so the order endpoints skip the rule.
 */
import { fakeDb } from './helpers/fakeSupabase';
import * as W from '../utils/walkoverRules';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football', is_active: true })) }));
// eslint-disable-next-line import/first
import { getTieLineup, setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { seriesSpec } from '../utils/tieCore';

// typed loosely: the one-argument form is new (L3 FA-N3), so this file also compiles against the code before
const shortSquadLine = W.shortSquadLine as unknown as (...a: unknown[]) => string;

test('FA-N3: the same need → one clause; different needs → each side its own', () => {
  expect(shortSquadLine([{ name: 'Lions', count: 4, need: 6 }, { name: 'Tigers', count: 0, need: 6 }])).toBe('Lions has 4 players and Tigers has no players; this tournament needs 6.');
  expect(shortSquadLine([{ name: 'Lions', count: 4, need: 6 }, { name: 'Tigers', count: 3, need: 5 }])).toBe('Lions has 4 players (6 needed) and Tigers has 3 players (5 needed).');
});

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const ME = id(3); const TA = id(10); const TB = id(11);
const seed = () => {
  db = fakeDb({
    tournaments: [{ id: T, created_by: ME, parent_id: null, settings: { v: 1, minPlayers: 6 }, fixtures_generated: true, format: 'knockout', entry_kind: 'team' }],
    tournament_organisers: [], teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [1, 2, 3].map((i) => ({ id: id(7000 + i), team_id: TA, user_id: id(100 + i) })),
    users: [], match_participants: [], match_tie_trumps: [],
    matches: [{ id: M, sport_id: 's-fb', tournament_id: T, status: 'scheduled', rules: { tie: seriesSpec(3) }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: ME, tie_toss: null }],
  });
};
const resp = () => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};

test('FA-N6: a series has no order minimum — min_players null, and its games\' names are not refused for it', async () => {
  seed();
  const g = resp(); await getTieLineup({ userId: ME, params: { id: M } } as any, g);
  expect(g.statusCode).toBe(200);
  expect(g.body.min_players).toBeNull();
  const s = resp(); await setTieLineup({ userId: ME, params: { id: M }, body: { side: 'A', lineup: { G1: [id(101)], G2: [id(102)], G3: [id(103)] } } } as any, s);
  expect(s.body?.code).not.toBe('TOO_FEW_PLAYERS');
  expect(s.statusCode).toBe(200);
});
