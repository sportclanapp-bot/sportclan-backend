/**
 * FB-7 B (Dipak, 4 Dec 2026) · an optional position per squad player (migration 184): saved with the squad,
 * read back, refused when it isn't GK / DEF / MID / FWD; the squads' positioned players for the award pick lists.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `abababab-abab-4bab-8bab-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const CAP = id(3); const P1 = id(4); const P2 = id(5); const CAP2 = id(6);
const TA = id(10); const TB = id(11);
const mk = () => fakeDb({
  tournaments: [{ id: T, created_by: ORG, parent_id: null, settings: { v: 1 }, fixtures_generated: false, registration_deadline: null, entry_kind: 'team', format: 'league' }],
  tournament_organisers: [],
  tournament_entries: [{ tournament_id: T, team_id: TA, status: 'approved' }, { tournament_id: T, team_id: TB, status: 'approved' }],
  teams: [{ id: TA, name: 'Lions', created_by: CAP }, { id: TB, name: 'Tigers', created_by: CAP2 }],
  team_members: [{ team_id: TA, user_id: CAP, role: 'captain', jersey_number: 1 }, { team_id: TA, user_id: P1, role: 'player', jersey_number: 7 }, { team_id: TB, user_id: CAP2, role: 'captain', jersey_number: 1 }],
  users: [CAP, P1, P2, ORG, CAP2].map((u, i) => ({ id: u, name: ['Cap', 'Ravi', 'Amit', 'Org', 'Kiran'][i], deleted_at: null })),
  tournament_squads: [], matches: [], match_events: [],
});
let db = mk();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { getSquad, setSquad, getSquadPositions } from '../controllers/squads.controller';

const run = async (fn: any, userId: string, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: { ...params }, body, query: {} } as any, r);
  return r;
};

test('a position is saved with the squad, read back, changed on its own, cleared; anything else refused', async () => {
  db = mk();
  const s = await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP, jersey_number: 1, position: 'GK' }, { user_id: P1, jersey_number: 7 }, { guest_name: 'Raju', position: 'DEF' }] });
  expect(s.statusCode).toBe(200);
  expect(s.body.players.map((p: any) => [p.name, p.jersey_number, p.position])).toEqual([['Cap', 1, 'GK'], ['Ravi', 7, null], ['Raju', null, 'DEF']]);
  // the position alone changes (same shirt numbers)
  const c = await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP, jersey_number: 1, position: 'GK' }, { user_id: P1, jersey_number: 7, position: 'FWD' }, { guest_name: 'Raju', position: null }] });
  expect(c.body.players.map((p: any) => p.position)).toEqual(['GK', 'FWD', null]);
  expect((await run(getSquad, P2, { id: T, teamId: TA })).body.players.map((p: any) => p.position)).toEqual(['GK', 'FWD', null]);
  // L3 review: a save that leaves the position out (an older app, a sport without positions) keeps the stored ones
  const kept = await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP, jersey_number: 12 }, { user_id: P1, jersey_number: 7 }, { guest_name: 'Raju' }] });
  expect(kept.body.players.map((p: any) => [p.jersey_number, p.position])).toEqual([[12, 'GK'], [7, 'FWD'], [null, null]]);
  const bad = await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP, position: 'Keeper' }] });
  expect([bad.statusCode, bad.body.error]).toEqual([400, 'A position is GK, DEF, MID or FWD.']);
  expect((await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP, position: '' }] })).statusCode).toBe(200); // '' = none
  // the members suggested before a squad is saved have none
  expect((await run(getSquad, CAP2, { id: T, teamId: TB })).body.players.map((p: any) => p.position)).toEqual([null]);
});

test('the positioned players of every squad: goalkeepers first, then by team and name; none without a position', async () => {
  db = mk();
  await run(setSquad, CAP, { id: T, teamId: TA }, { players: [{ user_id: CAP, jersey_number: 1, position: 'DEF' }, { user_id: P1, jersey_number: 7, position: 'GK' }, { guest_name: 'Raju' }] });
  await run(setSquad, CAP2, { id: T, teamId: TB }, { players: [{ user_id: CAP2, jersey_number: 1, position: 'GK' }, { guest_name: 'Zed', position: 'FWD' }] });
  const r = await run(getSquadPositions, P2, { id: T });
  expect(r.body.players.map((p: any) => [p.position, p.name, p.team_name, p.jersey_number])).toEqual([
    ['GK', 'Ravi', 'Lions', 7], ['GK', 'Kiran', 'Tigers', 1], ['DEF', 'Cap', 'Lions', 1], ['FWD', 'Zed', 'Tigers', null],
  ]);
  expect((await run(getSquadPositions, P2, { id: id(99) })).statusCode).toBe(404);
});
