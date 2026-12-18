/**
 * Phase 5 security SEC-W-3j (re-audit round 7 B2, 14 Dec 2026; Dipak's rule AD-DOB-ROOT-b). The re-check that runs when
 * an admin approves a date-of-birth change read every pair member's date as it was then — a private partner who never
 * acted, a private setter — and told the side's captains "Set the order again" only when the order failed. Whether the
 * notice came was one bit of a private age per approval, with no act of the private player (aud7ProbeRevalOracle R-A /
 * R-B; R-C with one-day "typo" corrections and the number moved between approvals). Now, on an approval, every order
 * not yet played that pairs the person in a "pairs N+" match takes the "needs setting again" branch unconditionally:
 * no one's date is read, no sum is worked out, and the notice carries only "this person's date changed".
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const Q = id(4); const P = id(6); const PUB = id(7); const V = id(8); const PL = id(9); const TA = id(10); const TB = id(11); const ADMIN = id(99);
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
let db = fakeDb({});
let managers = new Set<string>([CAP]);
/** every column list read from `users` (to show the re-check reads no date) */
const userReads: string[] = [];
jest.mock('../utils/supabase', () => ({ get supabase() {
  return { ...db.client, from: (t: string) => { const b = db.client.from(t); if (t !== 'users') return b; const sel = b.select; b.select = (c?: string, o?: unknown) => { userReads.push(String(c ?? '*')); return sel(c, o); }; return b; } };
} }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && managers.has(u)) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
const notes: Array<{ to: string[]; title: string; body: string }> = [];
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async (to: string[], n: { title: string; body: string }) => { notes.push({ to, title: n.title, body: n.body }); }) }));
// eslint-disable-next-line import/first
import { setTieLineup, revalidateTieOrders } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest } from '../controllers/dobChange.controller';

const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
const mk = (qDob: string, capDob: string, capPrivate: boolean, r1 = 80) => {
  notes.length = 0;
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [[CAP, 'captain'], [Q, 'player'], [P, 'player'], [PUB, 'player'], [V, 'vice_captain'], [PL, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: capDob, show_dob: !capPrivate, created_at: OLD },
      { id: Q, name: 'Q', username: 'q', dob: qDob, show_dob: false, created_at: OLD },
      { id: P, name: 'Puppet', username: 'pup', dob: '1930-01-01', show_dob: true, created_at: OLD },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true, created_at: OLD },
      { id: V, name: 'Vice', username: 'vice', dob: '1960-01-01', show_dob: true, created_at: OLD },
      { id: PL, name: 'Player', username: 'player', dob: '1960-01-01', show_dob: true, created_at: OLD },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], dob_change_requests: [], tournament_invites: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: r1 }, { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 20 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};
const approve = async (u: string, dob: string) => {
  // AD-DOB-COOLDOWN (round 8): one approved change per 30 days — each step here is a month after the last
  for (const r of db.t('dob_change_requests') as any[]) if (r.status === 'approved') r.decided_at = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const rq = await run(requestDobChange, u, { dob }, {});
  if (rq.statusCode !== 200) return `rq${rq.statusCode}`;
  const ok = await run(adminDecideDobRequest, ADMIN, {}, { id: rq.body.pending.id, action: 'approve' });
  return ok.statusCode === 200 ? 'ok' : `ap${ok.statusCode}`;
};
const heard = (u: string) => notes.filter((n) => n.to.includes(u) && n.title === 'Set the order again').length;
const YEARS = [2010, 2000, 1990, 1980, 1970];

/** R-A: the attacker captain pairs private Q with his puppet P; Q is asked and never acts; P's dates are approved */
const scanA = async (qDob: string) => {
  managers = new Set([CAP]);
  mk(qDob, '1960-01-01', false);
  const set = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } });
  const out = [`set:${set.statusCode}${set.body?.confirm_fit ? 'cf' : ''}`];
  for (const y of YEARS) { const before = heard(CAP); const a = await approve(P, `${y}-01-01`); out.push(`${y}:${a}:${heard(CAP) > before ? 'TOLD' : '-'}`); }
  return out.join(' ');
};
/** R-B: the private captain C pairs himself with P once (saved); the attacker is the vice-captain V */
const scanB = async (capDob: string) => {
  managers = new Set([CAP, V]);
  mk('1950-01-01', capDob, true);
  const set = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, P], R2: [V, PUB] } });
  const out = [`set:${set.statusCode}${set.body?.confirm_fit ? 'cf' : ''} saved=${db.t('match_participants').length}`];
  for (const y of YEARS) { const before = heard(V); const a = await approve(P, `${y}-01-01`); out.push(`${y}:${a}:${heard(V) > before ? 'TOLD' : '-'}`); }
  return out.join(' ');
};
/** R-C: the attacker is the casual tie's creator and captain, paired with private Q (asked, never answers); his own
 *  one-day "typo" corrections are approved, and the number is moved between them (straight in the database) */
const scanC = async (qDob: string) => {
  managers = new Set([CAP]);
  mk(qDob, '1980-01-01', true, 40);
  const set = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, Q], R2: [P, PUB] } });
  const out = [`set:${set.statusCode}${set.body?.confirm_fit ? 'cf' : ''}`];
  let flip = false;
  for (const n of [70, 80, 90, 100, 110]) {
    (db.t('matches') as any[])[0].rules.tie.rubbers[0].pairAgeMin = n; flip = !flip;
    const before = heard(CAP); const a = await approve(CAP, flip ? '1980-01-02' : '1980-01-01');
    out.push(`N${n}:${a}:${heard(CAP) > before ? 'TOLD' : '-'}`);
  }
  return out.join(' ');
};

test('aud7 probe R-A (regression): approvals of the puppet\'s date tell the captain the same whatever the never-acting private Q\'s age', async () => {
  const a = await scanA('1990-06-01'); const b = await scanA('1980-06-01');
  expect(a).toBe(b);
  expect(a).toBe('set:200cf 2010:ok:TOLD 2000:ok:TOLD 1990:ok:TOLD 1980:ok:TOLD 1970:ok:TOLD');
});

test('aud7 probe R-B (regression): the vice-captain hears the same whatever the private captain\'s age', async () => {
  const a = await scanB('1990-06-01'); const b = await scanB('1980-06-01');
  expect(a).toBe(b);
  expect(a).toBe('set:200 saved=4 2010:ok:TOLD 2000:ok:- 1990:ok:- 1980:ok:- 1970:ok:-'); // N5: the saved order is cleared at the first
});

test('aud7 probe R-C (regression): one-day corrections with the number moved between them read nothing of private Q', async () => {
  const a = await scanC('1990-06-01'); const b = await scanC('1980-06-01');
  expect(a).toBe(b);
  expect(a).toBe('set:200cf N70:ok:TOLD N80:ok:TOLD N90:ok:TOLD N100:ok:TOLD N110:ok:TOLD');
});

test('the re-check reads no one\'s date: no birth date is read from users while it runs', async () => {
  managers = new Set([CAP]);
  mk('1990-06-01', '1960-01-01', false);
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } });
  userReads.length = 0;
  await revalidateTieOrders(P);
  expect(userReads.filter((c) => /dob|\*/.test(c))).toEqual([]);
  expect(heard(CAP)).toBe(1);
});

test('an order that doesn\'t pair the person in a "pairs N+" match is left alone; the waiting order that does is marked', async () => {
  managers = new Set([CAP]);
  mk('1990-06-01', '1960-01-01', false);
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } });
  const before = heard(CAP);
  await revalidateTieOrders(PL); // not in the order
  expect(heard(CAP)).toBe(before);
  expect((db.t('tie_fit_asks') as any[]).every((a) => a.detail.stale === undefined)).toBe(true);
  await revalidateTieOrders(P);
  expect((db.t('tie_fit_asks') as any[]).filter((a) => a.status === 'pending').every((a) => typeof a.detail.stale === 'string')).toBe(true);
});

test('an order the person is saved in after leaving the team still takes the branch', async () => {
  managers = new Set([CAP]);
  mk('1950-01-01', '1960-01-01', false);
  const s = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, P], R2: [V, PUB] } });
  expect(s.body).toMatchObject({ ok: true });
  db.tables.team_members = (db.t('team_members') as any[]).filter((m) => m.user_id !== P); // P left the team
  await revalidateTieOrders(P);
  expect(heard(CAP)).toBe(1);
});
