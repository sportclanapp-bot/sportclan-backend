/**
 * Phase 5 security, re-audit round 7 N5 (14 Dec 2026). A saved tie order that pairs a person whose date-of-birth change
 * an admin approved stayed saved and playable: it had been checked on the old date, and the captains were only told.
 * Now (with SEC-W-3j's unconditional branch) the side's saved order is cleared — archived with the reason — and the
 * captains set it again: their own set checks the new date. Nothing about anyone's age decides it, so clearing it
 * shows nobody anything. The other side's order and orders not pairing the person stay.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const ZED = id(6); const PUB = id(7); const BCAP = id(8); const B1 = id(9); const AX = id(12); const B2 = id(13); const B3 = id(14); const TA = id(10); const TB = id(11); const ADMIN = id(99);
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => (t === TA && u === CAP) || (t === TB && u === BCAP)) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest } from '../controllers/dobChange.controller';

const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
const mk = () => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [
      ...[[CAP, 'captain'], [ZED, 'player'], [PUB, 'player'], [AX, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
      ...[[BCAP, 'captain'], [B1, 'player'], [B2, 'player'], [B3, 'player']].map(([u, role], i) => ({ id: id(80 + i), team_id: TB, user_id: u, role })),
    ],
    users: [CAP, ZED, PUB, AX, BCAP, B1, B2, B3].map((u, i) => ({ id: u, name: `U${i}`, username: `u${i}`, dob: '1960-01-01', show_dob: true, created_at: OLD })),
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], dob_change_requests: [], tournament_invites: [], deleted_records: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};
const approve = async (u: string, dob: string) => {
  const rq = await run(requestDobChange, u, { dob }, {});
  return run(adminDecideDobRequest, ADMIN, {}, { id: rq.body.pending.id, action: 'approve' });
};
const side = (s: 'A' | 'B') => (db.t('match_participants') as any[]).filter((p) => p.team_side === s).length;

test('an approved change clears the side\'s saved order that pairs the person (archived with the reason); with both in, the other side\'s too (round 8 N2)', async () => {
  mk();
  expect((await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [ZED, PUB], R2: [CAP, AX] } })).body).toMatchObject({ ok: true });
  expect((await run(setTieLineup, BCAP, { side: 'B', lineup: { R1: [BCAP, B1], R2: [B2, B3] } })).body).toMatchObject({ ok: true });
  expect([side('A'), side('B')]).toEqual([4, 4]);
  const ok = await approve(ZED, '1961-01-01'); // a one-year correction; the order would still fit — it is cleared all the same
  expect(ok.body).toMatchObject({ ok: true, status: 'approved' });
  // re-audit round 8 N2: both orders were in (each side had seen the other's), so the other side's is cleared too
  expect([side('A'), side('B')]).toEqual([0, 0]);
  expect((db.t('deleted_records') as any[]).map((r) => r.deleted_reason)).toEqual(expect.arrayContaining(['tie order: a date of birth in it changed — set it again']));
  // the captain sets it again: his own set checks the new date
  const again = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [ZED, PUB], R2: [CAP, AX] } });
  expect(again.body).toMatchObject({ ok: true });
  expect(side('A')).toBe(4);
});

test('kept: a saved order that pairs the person only in a match with no combined-age rule stays', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB], R2: [ZED, AX] } });
  expect(side('A')).toBe(4);
  await approve(ZED, '1961-01-01');
  expect(side('A')).toBe(4);
});
