/**
 * Phase 5 security, re-audit round 7 N1 (14 Dec 2026): three rules with no test (the auditor's mutants survived).
 *  - R2-a: "Set the order again" after an approved change goes to the side's captain and vice-captain ONLY — the
 *    recipient list is the leak boundary (the whole team passed every test).
 *  - L-b: a failed read of the eligibility rows counts as LOCKED (eligibilityLocked treating it as unlocked passed).
 *  - R1-f: an approval forgets the person's cached parent-approval state — an approved change crossing 18 shows at
 *    once, not when the cache runs out (an approval without forgetConsent passed).
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const VICE = id(4); const P = id(6); const PL = id(7); const PL2 = id(8); const TA = id(10); const TB = id(11); const BCAP = id(12); const EV = id(20); const ADMIN = id(99);
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
let db = fakeDb({});
const failing = new Set<string>();
const client = () => ({
  ...db.client,
  from: (name: string) => {
    const b = db.client.from(name);
    if (!failing.has(name)) return b;
    const p: any = new Proxy(b, { get(t: any, k) { if (k === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: null, count: null, error: { message: 'read failed' } })); const v = t[k]; return typeof v === 'function' ? (...a: unknown[]) => { v.apply(t, a); return p; } : v; } });
    return p;
  },
});
jest.mock('../utils/supabase', () => ({ get supabase() { return client(); } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
const notes: Array<{ to: string[]; title: string }> = [];
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async (to: string[], n: { title: string }) => { notes.push({ to: [...to], title: n.title }); }) }));
// eslint-disable-next-line import/first
import { setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest } from '../controllers/dobChange.controller';
// eslint-disable-next-line import/first
import { eligibilityLocked } from '../utils/eligibilityLock';
// eslint-disable-next-line import/first
import { consentState, clearConsentCache } from '../utils/parentalConsent';

const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
const yearsAgo = (n: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - n); d.setUTCMonth(0, 1); return d.toISOString().slice(0, 10); };
const mk = () => {
  failing.clear(); notes.length = 0; clearConsentCache();
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [
      ...[[CAP, 'captain'], [VICE, 'vice_captain'], [P, 'player'], [PL, 'player'], [PL2, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
      { id: id(80), team_id: TB, user_id: BCAP, role: 'captain' },
    ],
    users: [CAP, VICE, P, PL, PL2, BCAP].map((u, i) => ({ id: u, name: `U${i}`, username: `u${i}`, dob: '1960-01-01', show_dob: true, created_at: OLD })),
    match_participants: [], match_tie_trumps: [], tournaments: [{ id: EV, settings: {} }], tournament_entries: [], tie_fit_asks: [], dob_change_requests: [], tournament_invites: [], parental_consents: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};
const approve = async (u: string, dob: string) => {
  const rq = await run(requestDobChange, u, { dob }, {});
  expect(rq.statusCode).toBe(200);
  return run(adminDecideDobRequest, ADMIN, {}, { id: rq.body.pending.id, action: 'approve' });
};

test('R2-a: "Set the order again" goes to the side\'s captain and vice-captain only — never the players, never the other side', async () => {
  mk();
  expect((await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [P, PL], R2: [CAP, PL2] } })).body).toMatchObject({ ok: true });
  await approve(P, '1961-01-01');
  const told = notes.filter((n) => n.title === 'Set the order again');
  expect(told).toHaveLength(1);
  expect([...told[0]!.to].sort()).toEqual([CAP, VICE].sort());
});

test('L-b: a failed read of the eligibility rows counts as locked', async () => {
  mk();
  expect(await eligibilityLocked({ id: EV, settings: {} })).toBe(false);
  failing.add('tournament_invites');
  expect(await eligibilityLocked({ id: EV, settings: {} })).toBe(true);
  failing.clear(); failing.add('tournament_entries');
  expect(await eligibilityLocked({ id: EV, settings: {} })).toBe(true);
});

test('R1-f: an approval forgets the cached parent-approval state — a change crossing 18 shows at once', async () => {
  mk();
  (db.t('users').find((u: any) => u.id === P) as any).dob = yearsAgo(16);
  expect((await consentState(P)).minor).toBe(true); // cached now
  const ok = await approve(P, yearsAgo(30));
  expect(ok.body).toMatchObject({ ok: true, status: 'approved' });
  expect((await consentState(P)).minor).toBe(false);
});
