/**
 * Phase 5 security, re-audit round 7 N2 (14 Dec 2026): raw birth dates outlived the account. The scrub and the 30-day
 * purge nulled `users.dob` but kept `dob_change_requests` (the date then and the date asked) and the tie asks'
 * `detail.set_dobs` (other people's raw dates: the setter's and then-public players'), on rows never pruned.
 * Now: an order's snapshot keeps ages on the order's day (`set_ages`), never a raw date; deleting an account (and the
 * purge) erases its requests and ends its own waiting asks; an hourly sweep drops every snapshot nothing can need —
 * a closed ask's after an hour, a waiting ask of a tie no longer scheduled (ended), a deleted account's age in a
 * waiting ask.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUB = id(7); const TA = id(10); const TB = id(11); const GONE = id(30);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
jest.mock('../utils/reauth', () => ({ reauthRefusal: jest.fn(async () => null) }));
jest.mock('../utils/sessionRevocation', () => ({ revokeSessionsNow: jest.fn(async () => undefined) }));
jest.mock('../utils/chatHeirsOnDelete', () => ({ handGroupsToHeirsOnDelete: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentHeirsOnDelete', () => ({ handTournamentsOnDelete: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { deleteAccount, purgeExpiredAccountsCore } from '../controllers/account.controller';
// eslint-disable-next-line import/first
import { pruneTieAskSnapshots } from '../utils/dobTraces';

const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
/** any of the birth dates in this file */
const RAW = /19[5-8]\d-\d{2}-\d{2}/;
const mk = () => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [CAP, KID, PUB].map((u, i) => ({ id: id(70 + i), team_id: TA, user_id: u, role: u === CAP ? 'captain' : 'player' })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: '1980-06-01', show_dob: false, created_at: OLD, deleted_at: null },
      { id: KID, name: 'Kiran', username: 'kiran', dob: '1950-01-01', show_dob: false, created_at: OLD, deleted_at: null },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true, created_at: OLD, deleted_at: null },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], tournament_invites: [], refresh_tokens: [], push_tokens: [],
    dob_change_requests: [
      { id: id(40), user_id: KID, current_dob: '1950-01-01', requested_dob: '1951-01-01', status: 'approved' },
      { id: id(41), user_id: KID, current_dob: '1951-01-01', requested_dob: '1952-01-01', status: 'pending' },
      { id: id(42), user_id: PUB, current_dob: '1960-01-01', requested_dob: '1961-01-01', status: 'pending' },
    ],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 60 }, { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 20 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};
const asks = () => db.t('tie_fit_asks') as any[];
const hourAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

test('an order\'s snapshot keeps ages on the order\'s day, never a raw date', async () => {
  mk();
  db.t('team_members').push({ id: id(79), team_id: TA, user_id: id(31), role: 'player' });
  db.t('users').push({ id: id(31), name: 'Ravi', username: 'ravi', dob: '1970-01-01', show_dob: true, created_at: OLD, deleted_at: null });
  const s = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID], R2: [PUB, id(31)] } });
  expect(s.body.confirm_fit).toBe(true);
  const d = asks()[0].detail;
  expect(Object.keys(d.set_ages).sort()).toEqual([CAP, PUB, id(31)].sort());
  expect(Object.values(d.set_ages).every((v) => typeof v === 'number')).toBe(true);
  expect(d.set_dobs).toBeUndefined();
  expect(JSON.stringify(d)).not.toMatch(RAW);
});

test('deleting an account erases its date-of-birth requests and ends its own waiting asks', async () => {
  mk();
  asks().push(
    { id: id(50), match_id: M, side: 'A', user_id: KID, asked_by: CAP, request: {}, detail: { set_ages: { [CAP]: 46 } }, status: 'pending' },
    { id: id(51), match_id: M, side: 'A', user_id: PUB, asked_by: KID, request: {}, detail: { set_ages: { [KID]: 76 } }, status: 'pending' },
  );
  const r = await run(deleteAccount, KID, { confirmation: 'DELETE' }, {});
  expect(r.statusCode).toBe(200);
  expect((db.t('dob_change_requests') as any[]).map((x) => x.user_id)).toEqual([PUB]);
  expect(asks().map((a) => a.status)).toEqual(['cancelled', 'cancelled']);
});

test('the purge erases them again (deletion\'s run is best effort)', async () => {
  mk();
  const u = db.t('users').find((x: any) => x.id === KID) as any;
  u.deleted_at = new Date(Date.now() - 40 * 86_400_000).toISOString(); u.purged_at = null;
  const out = await purgeExpiredAccountsCore();
  expect(out.ids).toEqual([KID]);
  expect((db.t('dob_change_requests') as any[]).map((x) => x.user_id)).toEqual([PUB]);
});

test('the sweep drops snapshots nothing can need: closed an hour ago, a tie no longer scheduled, a deleted account\'s age', async () => {
  mk();
  db.t('users').push({ id: GONE, name: 'Deleted User', username: 'deleted_x', dob: null, deleted_at: hourAgo(2) });
  const M2 = id(3000);
  db.t('matches').push({ ...(db.t('matches')[0] as any), id: M2, status: 'completed' });
  asks().push(
    { id: id(60), match_id: M, side: 'A', user_id: KID, asked_by: CAP, request: {}, detail: { set_ages: { [CAP]: 46 }, crossed: { by: CAP, request: {}, set_ages: { [CAP]: 46 } } }, status: 'cancelled', decided_at: hourAgo(2) },
    { id: id(61), match_id: M, side: 'A', user_id: KID, asked_by: CAP, request: {}, detail: { set_ages: { [CAP]: 46 } }, status: 'accepted', decided_at: hourAgo(0.1) }, // too recent
    { id: id(62), match_id: M2, side: 'A', user_id: PUB, asked_by: CAP, request: {}, detail: { set_ages: { [CAP]: 46 } }, status: 'pending', decided_at: null },
    { id: id(63), match_id: M, side: 'A', user_id: PUB, asked_by: CAP, request: {}, detail: { asked_dob: 'fp', set_ages: { [CAP]: 46, [GONE]: 30 } }, status: 'pending', decided_at: null },
    { id: id(64), match_id: M, side: 'B', user_id: PUB, asked_by: CAP, request: {}, detail: { asked_dob: 'fp2', set_dobs: { [CAP]: '1980-06-01' } }, status: 'pending', decided_at: null }, // a raw snapshot of before this round
  );
  const n = await pruneTieAskSnapshots();
  expect(n).toBe(4);
  const by = (k: number) => asks().find((a) => a.id === id(k));
  expect(by(60).detail).toEqual({});
  expect(by(61).detail.set_ages).toEqual({ [CAP]: 46 });
  expect([by(62).status, by(62).detail]).toEqual(['cancelled', {}]);
  expect(by(63).detail).toEqual({ asked_dob: 'fp', set_ages: { [CAP]: 46 } });
  expect(by(64).detail).toEqual({ asked_dob: 'fp2' });
  expect(JSON.stringify(asks().map((a) => a.detail))).not.toMatch(RAW);
  expect(await pruneTieAskSnapshots()).toBe(0); // a second sweep has nothing to do
});
