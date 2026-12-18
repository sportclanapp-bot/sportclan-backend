/**
 * Phase 5 security SEC-W-3f (re-audit round 4 B1, 14 Dec 2026). SEC-W-3e bound a tie pairing's confirm to her birth
 * date as it was when the order was set: `answerTieFit` compared her date with the ask's fingerprint — and then the
 * replay (`setTieLineup`) read her birth date AGAIN. A save of her own date landing between the two reads (a second
 * request racing the accept) passed the fingerprint on date X and checked the captain's private date against date Y,
 * her choice; a refusal kept the ask open, so she saved X back and tried again — the captain's age to the year (the
 * re-auditor's probe aud4ProbeTieRace is the first test). The same pattern sat inside `setTieLineup`: its check used
 * one `users` read while `tieFitConfirmed` re-read the confirmed players' dates for their fingerprints (a confirmed
 * second account saving Y before the first read and X before the second counted as confirmed with Y checked).
 * Now every birth date is read ONCE a request: the accept reads hers (and her partners') once, checks the fingerprint
 * on it and hands the same values to the replay; the replay reads everyone else once and decides on that one map
 * (the check, who counts as confirmed, and what a new ask is bound to); the accepted ask is bound to the same values.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUP = id(5); const XAV = id(6); const PUB = id(7); const TA = id(10); const TB = id(11);
let db = fakeDb({});
/** a concurrent profile save of someone's own birth date, landing inside the accept */
const race: { to: string | null; users: ((n: number) => void) | null; n: number } = { to: null, users: null, n: 0 };
jest.mock('../utils/supabase', () => ({ get supabase() {
  return new Proxy(db.client, { get: (o: any, k) => (k === 'from' ? (t: string) => { if (t === 'users' && race.users) race.users(++race.n); return o.from(t); } : o[k]) });
} }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => {
  if (race.to) { (db.t('users').find((x: any) => x.id === KID) as any).dob = race.to; race.to = null; } // the re-auditor's window: before the replay's users read
  return t === TA && u === CAP;
}) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { dobPrint } from '../utils/eligibilityLock';

type Rubber = { key: string; label: string; players: number; pairAgeMin?: number };
const X = '2000-01-01'; // her date when asked (26)
const mk = (capDob: string, rubbers: Rubber[] = [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }]) => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [CAP, KID, PUP, XAV, PUB].map((u, i) => ({ id: id(70 + i), team_id: TA, user_id: u })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: capDob, show_dob: false }, // the secret
      { id: KID, name: 'Kiran', username: 'kiran', dob: X, show_dob: false },
      { id: PUP, name: 'Puja', username: 'puja', dob: '1950-01-01', show_dob: false },
      { id: XAV, name: 'Xavi', username: 'xavi', dob: '1960-01-01', show_dob: false },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers, win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
  race.to = null; race.users = null; race.n = 0;
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {} } as any, r);
  return r;
};
const setDob = (u: string, dob: string) => { (db.t('users').find((x: any) => x.id === u) as any).dob = dob; };
const pending = (u: string) => (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === u && a.status === 'pending');
const accept = (u: string) => run(answerTieFit, u, {}, { id: M, askId: pending(u).id, action: 'accept' });
const saved = () => db.t('match_participants').length;

// The re-auditor's probe (aud4ProbeTieRace), as a regression test: the save lands inside isTeamManager, which the
// replay calls before its users read. LEAK if a 36- and a 46-year-old captain give different scans.
const scanTeamManager = async (capDob: string) => {
  mk(capDob);
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const out: string[] = [];
  for (const y of [1998, 1994, 1990, 1986, 1982, 1978]) {
    setDob(KID, X); // back to the asked date before each accept
    if (!pending(KID)) { out.push(`${y}:no-ask`); break; }
    race.to = `${y}-01-01`;
    const r = await accept(KID);
    out.push(`${y}:${r.statusCode}`);
    if (r.statusCode === 200) break;
  }
  return out.join(' ') + ` saved=${saved()}`;
};
test('PROBE aud4 tie race: a save of her own birth date between the fingerprint check and the replay reads nothing of the captain’s', async () => {
  const a = await scanTeamManager('1990-06-01'); // captain 36
  const b = await scanTeamManager('1980-06-01'); // captain 46
  expect(a).toBe(b);
  expect(a).toMatch(/saved=0$/);
});

// Wherever the save lands after the fingerprint check (here: right after it, so every later read would see it), the
// accept decides on the date it checked.
const scanAnyWindow = async (capDob: string) => {
  mk(capDob);
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const out: string[] = [];
  for (const y of [1998, 1994, 1990, 1986, 1982, 1978]) {
    setDob(KID, X);
    if (!pending(KID)) { out.push(`${y}:no-ask`); break; }
    race.n = 0;
    race.users = (n) => { if (n === 2) setDob(KID, `${y}-01-01`); }; // after the accept's own read (the first)
    const r = await accept(KID);
    race.users = null;
    out.push(`${y}:${r.statusCode}`);
    if (r.statusCode === 200) break;
  }
  return out.join(' ') + ` saved=${saved()}`;
};
test('a save landing anywhere after her fingerprint check: the replay uses the date that was checked (scans identical)', async () => {
  const a = await scanAnyWindow('1990-06-01');
  const b = await scanAnyWindow('1980-06-01');
  expect(a).toBe(b);
  expect(a).toMatch(/saved=0$/);
});

// Inside setTieLineup: Puja (a second account) confirmed the captain + Puja pairing on her real date; then her date
// reads Y in the replay's check and X in any other read (two saves). Xavi's confirm must not count her confirmation
// with Y checked against the captain's private date.
const flowTwoSaves = async (capDob: string) => {
  mk(capDob, [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 20 }]);
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUP], R2: [XAV, PUB] } });
  const p = await accept(PUP); // 76 + the captain ≥ 80: confirmed, waiting for Xavi
  race.n = 0;
  race.users = (n) => setDob(PUP, n === 2 ? '1990-01-01' : '1950-01-01'); // Y (36) on the replay's read, X elsewhere
  const x = await accept(XAV);
  race.users = null;
  return `${p.statusCode} ${x.statusCode}:${JSON.stringify(x.body)} saved=${saved()}`;
};
test('a confirmed player’s fingerprint is compared on the same read the check uses (two saves can’t split them)', async () => {
  const a = await flowTwoSaves('1990-06-01'); // 36 + 36 < 80
  const b = await flowTwoSaves('1980-06-01'); // 46 + 36 ≥ 80
  expect(a).toBe(b);
  expect(a).toMatch(/saved=0$/);
});

// G1-b (the re-auditor's surviving mutant): her date moved without tapping; the captain sets the same order again —
// the waiting ask is bound afresh to her date as it is now, so her confirm runs (not 409).
test('the captain setting the same order again re-binds a waiting ask to her birth date as it is now', async () => {
  mk('1980-06-01', [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 60 }]);
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const askId = pending(KID).id;
  setDob(KID, '1995-01-01');
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  expect(pending(KID).id).toBe(askId); // the same ask, nothing sent twice
  const r = await accept(KID);
  expect(r.statusCode).toBe(200);
  expect(saved()).toBe(2);
});

// Re-audit round 5 N2.1 (the re-auditor's surviving mutant B1-b): her accepted ask is bound to the birth date her check
// ran on (the accept's one read), not to a read after the replay — a save landing after her read doesn't move it.
test('her accepted ask is bound to the date her check read, not a later read', async () => {
  mk('1980-06-01', [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 60 }]); // 46 + 26 ≥ 60: it passes
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const askId = pending(KID).id;
  race.n = 0;
  race.users = (n) => { if (n === 2) setDob(KID, '1990-01-01'); }; // Y, saved after the accept's own read (X)
  const r = await accept(KID);
  race.users = null;
  expect(r.statusCode).toBe(200);
  const done = (db.t('tie_fit_asks') as any[]).find((a) => a.id === askId);
  expect(done.detail.dobs[KID]).toBe(dobPrint(M, KID, X));
  expect(done.detail.dobs[KID]).not.toBe(dobPrint(M, KID, '1990-01-01'));
});
