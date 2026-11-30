/**
 * E64 final F-44 (Dipak's decision 44 change, 1 Dec 2026): a team tie's order (badminton / TT team events) holds the
 * tournament's fewest players too, as a match's line-up does (D-24). The players a side names across its matches,
 * each once, below settings.minPlayers → 409 TOO_FEW_PLAYERS naming the team; never more than the order can name
 * (S1 D1 S2 D2 S3 names at most 7). GET /matches/:id/tie-lineup says what each side needs (min_players).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { getTieLineup, setTieLineup } from '../controllers/tieLineup.controller';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const ME = id(3); const TA = id(10); const TB = id(11);
const a = (n: number) => id(100 + n);
const seed = (settings: object, tournament = true) => {
  db = fakeDb({
    tournaments: [{ id: T, created_by: ME, parent_id: null, settings: { v: 1, ...settings }, fixtures_generated: true, format: 'league', entry_kind: 'team' }],
    tournament_organisers: [],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [...Array.from({ length: 8 }, (_, i) => ({ id: id(7000 + i), team_id: TA, user_id: a(i + 1) })), ...Array.from({ length: 8 }, (_, i) => ({ id: id(7100 + i), team_id: TB, user_id: id(200 + i) }))],
    users: [], match_participants: [], match_tie_trumps: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: tournament ? T : null, status: 'scheduled', rules: { rubbers: 5 }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: tournament ? null : ME, created_by: ME, tie_toss: null }],
  });
};
const resp = () => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const put = async (lineup: Record<string, string[]>) => { const r = resp(); await setTieLineup({ userId: ME, params: { id: M }, body: { side: 'A', lineup } } as any, r); return r; };
const get = async () => { const r = resp(); await getTieLineup({ userId: ME, params: { id: M } } as any, r); return r; };
// 4 different players: 1 plays S1 + D1, 2 plays S2 + D1, 3 plays S3 + D2, 4 plays D2
const four = { S1: [a(1)], D1: [a(1), a(2)], S2: [a(2)], D2: [a(3), a(4)], S3: [a(3)] };
const five = { S1: [a(1)], D1: [a(1), a(2)], S2: [a(5)], D2: [a(3), a(4)], S3: [a(3)] };
const six = { S1: [a(1)], D1: [a(2), a(6)], S2: [a(5)], D2: [a(3), a(4)], S3: [a(3)] };
const seven = { S1: [a(1)], D1: [a(2), a(6)], S2: [a(5)], D2: [a(3), a(4)], S3: [a(7)] };
const saved = () => db.t('match_participants').filter((p) => p.team_side === 'A').length;

test('fewest 5: an order naming 4 different players is refused, naming the team; nothing saved', async () => {
  seed({ minPlayers: 5 });
  const r = await put(four);
  expect([r.statusCode, r.body.code]).toEqual([409, 'TOO_FEW_PLAYERS']);
  expect(r.body.error).toBe('Lions has 4 players in the line-up — this tournament needs at least 5 a side. Add players before saving.');
  expect(r.body.min_players).toBe(5);
  expect(saved()).toBe(0);
});

test('fewest 5: five different players is fine', async () => {
  seed({ minPlayers: 5 });
  const r = await put(five);
  expect([r.statusCode, r.body.ok]).toEqual([200, true]);
  expect(saved()).toBe(5);
});

test('fewest 9: never more than the order can name (7) — 6 refused, 7 fine', async () => {
  seed({ minPlayers: 9 });
  const r = await put(six);
  expect([r.statusCode, r.body.code]).toEqual([409, 'TOO_FEW_PLAYERS']);
  expect(r.body.error).toBe('Lions has 6 players in the line-up — this tournament needs at least 7 a side. Add players before saving.');
  expect((await put(seven)).statusCode).toBe(200);
});

test('no rule, or a friendly tie: unchanged', async () => {
  seed({});
  expect((await put(four)).statusCode).toBe(200);
  seed({ minPlayers: 5 }, false);
  expect((await put(four)).statusCode).toBe(200);
});

test('the order screen is told what each side needs', async () => {
  seed({ minPlayers: 5 });
  expect((await get()).body.min_players).toEqual({ A: 5, B: 5 });
  seed({ minPlayers: 9 });
  expect((await get()).body.min_players).toEqual({ A: 7, B: 7 });
  seed({});
  expect((await get()).body.min_players).toBeNull();
});
