/**
 * Phase 5 security, re-audit round 8 N2 (fairness): an approved date-of-birth change clears a saved tie order that pairs
 * the person (round 7 N5). Once BOTH orders were in, each side had seen the other's: clearing only the person's side let
 * it set again knowing the other's order (aud8ProbeTieRowsDirect D2: "A sets again: 200 both_in=true"). Now both are
 * cleared (both set again, unseen) and both sides' captains hear the same neutral line. A failed read of the saved
 * orders fails the re-check (never "nothing to clear").
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const Q = id(4); const P = id(6); const PUB = id(7); const TA = id(10); const TB = id(11); const CB = id(12); const B1 = id(13); const B2 = id(14); const B3 = id(15); const ADMIN = id(99);
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
let failParticipantsRead = false;
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() {
  return { ...db.client, from: (t: string) => { const b = db.client.from(t); if (t === 'match_participants' && failParticipantsRead) { const sel = b.select; b.select = (...a: unknown[]) => { const q = sel(...a); if (a[0] === 'user_id, team_side, role') q.then = (res: any) => Promise.resolve(res({ data: null, error: { message: 'boom' } })); return q; }; } return b; } };
} }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => (t === TA && u === CAP) || (t === TB && u === CB)) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
// eslint-disable-next-line import/first
import { setTieLineup, getTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest } from '../controllers/dobChange.controller';
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';

const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
const mk = () => {
  failParticipantsRead = false;
  (notifyUsers as jest.Mock).mockClear();
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [...[[CAP, 'captain'], [Q, 'player'], [P, 'player'], [PUB, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
      ...[[CB, 'captain'], [B1, 'player'], [B2, 'player'], [B3, 'player']].map(([u, role], i) => ({ id: id(80 + i), team_id: TB, user_id: u, role }))],
    users: [CAP, Q, P, PUB, CB, B1, B2, B3].map((u, i) => ({ id: u, name: `U${i}`, username: `u${i}`, dob: '1960-01-01', show_dob: true, created_at: OLD, deleted_at: null })),
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], dob_change_requests: [], tournament_invites: [], match_events: [], tournament_squads: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null, is_ranked: false, format: null, overs: null, scorer_id: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn(), locals: {} }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};
const approve = async (u: string, dob: string) => {
  const rq = await run(requestDobChange, u, { dob }, {});
  return run(adminDecideDobRequest, ADMIN, {}, { id: rq.body.pending.id, action: 'approve' });
};
const told = () => (notifyUsers as jest.Mock).mock.calls.filter((c) => c[1]?.title === 'Set the order again').map((c) => [...(c[0] as string[])].sort().join(','));

test('D2 (aud8): both orders in; an approval for a side-A player clears BOTH; A sets again without having B\'s order to see', async () => {
  mk();
  expect((await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } })).statusCode).toBe(200);
  expect((await run(setTieLineup, CB, { side: 'B', lineup: { R1: [B1, B2], R2: [CB, B3] } })).statusCode).toBe(200);
  expect(!!(await run(getTieLineup, CAP, {})).body?.sides?.B?.lineup).toBe(true); // A saw B's
  expect((await approve(P, '1961-01-01')).body).toMatchObject({ ok: true, status: 'approved' });
  const after = (await run(getTieLineup, CAP, {})).body;
  expect([after?.sides?.A?.submitted, after?.sides?.B?.submitted]).toEqual([false, false]);
  expect(after?.sides?.B?.lineup ?? null).toBeNull();
  const again = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, PUB], R2: [CAP, P] } });
  expect(`${again.statusCode} both_in=${!!again.body?.both_in}`).toBe('200 both_in=false');
  // both sides' captains told, the same words
  expect(told().sort()).toEqual([CAP, CB].sort());
});

test('kept: only the person\'s side had an order in — the other side has nothing to clear and hears nothing', async () => {
  mk();
  expect((await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } })).statusCode).toBe(200);
  expect((await approve(P, '1961-01-01')).body).toMatchObject({ ok: true, status: 'approved' });
  expect((db.t('match_participants') as any[]).length).toBe(0);
  expect(told()).toEqual([CAP]);
});

test('kept: an approval for someone in neither order clears neither', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } });
  await run(setTieLineup, CB, { side: 'B', lineup: { R1: [B1, B2], R2: [CB, B3] } });
  (notifyUsers as jest.Mock).mockClear();
  expect((await approve(CB, '1961-01-01')).body).toMatchObject({ ok: true, status: 'approved' }); // in R2: no combined-age rule
  expect((db.t('match_participants') as any[]).length).toBe(8);
  expect(told()).toEqual([]);
});

test('a failed read of the saved orders fails the re-check — never "nothing to clear"', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } });
  const rq = await run(requestDobChange, P, { dob: '1961-01-01' }, {});
  failParticipantsRead = true;
  const ap = await run(adminDecideDobRequest, ADMIN, {}, { id: rq.body.pending.id, action: 'approve' });
  failParticipantsRead = false;
  expect(`${ap.statusCode}:${ap.body?.code}`).toBe('500:RECHECK_UNFINISHED');
  expect((db.t('users') as any[]).find((u) => u.id === P).dob).toBe('1960-01-01');
});
