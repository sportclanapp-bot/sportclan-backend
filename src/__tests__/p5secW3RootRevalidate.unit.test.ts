/**
 * Phase 5 security, SEC-W-3 root fix (Dipak's decision, 14 Dec 2026), part 2. Every age check of an order, line-up or
 * entry decides on the dates as they were when it was set (SEC-W-3h; the confirmations' fingerprints). A change an
 * admin APPROVES later re-validates what it touches: a tie order pairing the person in a "pairs N+ combined" match
 * takes the "needs setting again" branch (SEC-W-3j, round 7: unconditionally — no date is read): its waiting asks are
 * marked (a confirm of it saves nothing) and the side's captains hear one neutral line, no name, rule or age. The person's own confirmations in events (each made on the old date) no longer count: the next
 * check of an entry they're in asks them again.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const ZED = id(6); const PUB = id(7); const TA = id(10); const TB = id(11); const T = id(20);
const ADMIN = id(99);
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest } from '../controllers/dobChange.controller';
// eslint-disable-next-line import/first
import { fitConfirmed, dobPrint } from '../utils/eligibilityLock';
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';

const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString(); // every account is past its first 7 days
const RUBBERS = [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 20 }];
const mk = () => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [[CAP, 'captain'], [KID, 'player'], [ZED, 'player'], [PUB, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: '1980-06-01', show_dob: false, created_at: OLD },
      { id: KID, name: 'Kiran', username: 'kiran', dob: '1950-01-01', show_dob: false, created_at: OLD },
      { id: ZED, name: 'Zed', username: 'zed', dob: '1950-01-01', show_dob: true, created_at: OLD },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true, created_at: OLD },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], dob_change_requests: [], tournament_invites: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: RUBBERS, win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
  (notifyUsers as jest.Mock).mockClear();
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r);
  return r;
};
const pending = (u: string) => (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === u && a.status === 'pending');
const saved = () => db.t('match_participants').length;
const toCaptain = () => (notifyUsers as jest.Mock).mock.calls.filter((c) => (c[0] as string[]).includes(CAP)).map((c) => `${c[1]?.title}|${c[1]?.body}`);
/** the person asks for a new date of birth; an admin approves it */
const approvedChange = async (u: string, dob: string) => {
  const rq = await run(requestDobChange, u, { dob }, {});
  expect(rq.statusCode).toBe(200);
  const ok = await run(adminDecideDobRequest, ADMIN, {}, { id: rq.body.pending.id, action: 'approve' });
  expect(ok.body).toMatchObject({ ok: true, status: 'approved' });
};
const NEEDS = 'Set the order again|The order for Lions vs Tigers needs setting again before it can be saved.';

test('a waiting order that an approved change makes fail: its asks are marked, a confirm saves nothing, the captain hears one neutral line', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, ZED], R2: [KID, PUB] } }); // Zed public 76 + Cap 46: passes
  expect(pending(KID)).toBeDefined();
  await approvedChange(ZED, '2010-01-01'); // 16 + 46 < 80 now
  expect(pending(KID).detail.stale).toEqual(expect.any(String));
  expect(toCaptain()).toEqual([NEEDS]);
  (notifyUsers as jest.Mock).mockClear();
  const k = await run(answerTieFit, KID, {}, { id: M, askId: pending(KID).id, action: 'accept' });
  expect(k.statusCode).toBe(200);
  expect(k.body).toMatchObject({ saved: false, waiting_for_partner: true });
  expect(saved()).toBe(0);
  expect(toCaptain()).toEqual([NEEDS]);
  expect(JSON.stringify((notifyUsers as jest.Mock).mock.calls)).not.toMatch(/Zed|Doubles 1|80|16/);
});

test('SEC-W-3j (re-audit round 7 B2, AD-DOB-ROOT-b): an approved change the order would still fit takes the same branch — no date is checked', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, ZED], R2: [KID, PUB] } });
  await approvedChange(ZED, '1945-01-01');
  expect(pending(KID).detail.stale).toEqual(expect.any(String));
  expect(toCaptain()).toEqual([NEEDS]);
  const k = await run(answerTieFit, KID, {}, { id: M, askId: pending(KID).id, action: 'accept' });
  expect(k.body).toMatchObject({ saved: false });
});

test('a saved order an approved change makes fail: the captains are told to set it again (no name, rule or age)', async () => {
  mk();
  (db.t('users').find((x: any) => x.id === ZED) as any).dob = '1960-01-01'; // Zed 66 + Pavan 66
  const s = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [ZED, PUB], R2: [CAP, KID] } }); // Zed + Pavan public; Cap + Kiran: Kiran asked
  expect(s.body.confirm_fit).toBe(true);
  const k = await run(answerTieFit, KID, {}, { id: M, askId: pending(KID).id, action: 'accept' });
  expect(k.body).toMatchObject({ saved: true });
  (notifyUsers as jest.Mock).mockClear();
  await approvedChange(PUB, '2015-01-01'); // Zed 66 + Pavan 11 < 80
  expect(toCaptain()).toEqual([NEEDS]);
  expect(saved()).toBe(0); // re-audit round 7 N5: cleared (archived) — they set it again, on the new date
});

test('approving again re-runs the re-check only (a re-check that didn’t finish can be finished)', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, ZED], R2: [KID, PUB] } });
  const rq = await run(requestDobChange, ZED, { dob: '2010-01-01' }, {});
  await run(adminDecideDobRequest, ADMIN, {}, { id: rq.body.pending.id, action: 'approve' });
  const a = pending(KID); delete a.detail.stale; // as if the first re-check had stopped short
  const again = await run(adminDecideDobRequest, ADMIN, {}, { id: rq.body.pending.id, action: 'approve' });
  expect(again.body).toEqual({ ok: true, status: 'approved', rechecked: true });
  expect(pending(KID).detail.stale).toEqual(expect.any(String));
});

test('their own confirmations in events lapse: the next check asks them again (their own act decides on the new date)', async () => {
  mk();
  db.t('tournament_invites').push(
    // re-audit round 8 B1 (SEC-W-3l): a record carries her own birth date's fingerprint (one without it counts as lapsed)
    { id: id(50), kind: 'eligibility', tournament_id: T, user_id: KID, invited_by: KID, status: 'accepted', options: { own: dobPrint(T, KID, '1950-01-01') } },
    { id: id(51), kind: 'eligibility', tournament_id: T, user_id: KID, invited_by: KID, status: 'accepted', options: { own: dobPrint(T, KID, '1950-01-01'), pair: [KID, PUB].sort(), dobs: {} } },
  );
  const dobOf = (u: string) => (db.t('users').find((x: any) => x.id === u) as any)?.dob;
  expect([...(await fitConfirmed(T, [KID], null, dobOf))]).toEqual([KID]);
  await approvedChange(KID, '1951-01-01');
  expect([...(await fitConfirmed(T, [KID], null, dobOf))]).toEqual([]);
  expect((db.t('tournament_invites') as any[]).every((r) => typeof r.options?.lapsed === 'string' && r.status === 'accepted')).toBe(true);
});
