/**
 * Phase 5 security SEC-W-3e (re-audit round 3 G1, 14 Dec 2026). A captain with a private birth date who pairs himself
 * with a team-mate in a "pairs N+ combined" rubber: on every replay of her confirm the captain's birth date was read
 * (he set the order, so it counted as consented), while hers was hers to move. Refused, her ask stayed open — so she
 * moved her own birth date and accepted again, and again, until the order saved: the captain's age to the year, then
 * day steps for the date (the re-auditor's probe aud3ProbeTieSetter is the first test).
 * Now the check is independent of anything the one confirming can vary:
 *  - each ask keeps a one-way fingerprint of the asked player's birth date as it was when the order was set, and the
 *    day the order was set; her confirm runs only while her birth date is that one (else the ask is over: "ask whoever
 *    set it to set it again", the same words whatever the ages), and the ages are taken on that day (waiting for a
 *    birthday and trying again gives nothing new);
 *  - a player's confirmation of an order holds only while their own birth date is unchanged too (a second account in
 *    the same order can't move hers and have a third player's confirm re-read the captain's).
 * No refusal or notice states or hints an age.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUP = id(5); const XAV = id(6); const PUB = id(7); const TA = id(10); const TB = id(11);
const mockNotify = jest.fn(async (..._a: unknown[]) => undefined);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: (...a: unknown[]) => (mockNotify as any)(...a) }));
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit } from '../controllers/tieLineup.controller';

type Rubber = { key: string; label: string; players: number; pairAgeMin?: number };
const mk = (capDob: string, rubbers: Rubber[] = [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 60 }], kidDob = '2015-01-01') => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [CAP, KID, PUP, XAV, PUB].map((u, i) => ({ id: id(70 + i), team_id: TA, user_id: u })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: capDob, show_dob: false }, // the secret
      { id: KID, name: 'Kiran', username: 'kiran', dob: kidDob, show_dob: false },
      { id: PUP, name: 'Puja', username: 'puja', dob: '1950-01-01', show_dob: false },
      { id: XAV, name: 'Xavi', username: 'xavi', dob: '1990-01-01', show_dob: false },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1990-01-01', show_dob: true },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers, win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {} } as any, r);
  return r;
};
const setDob = (u: string, dob: string) => { (db.t('users').find((x: any) => x.id === u) as any).dob = dob; };
/** her latest ask (whatever its state: a closed one is still what she'd tap) */
const askOf = (u: string) => (db.t('tie_fit_asks') as any[]).filter((a) => a.user_id === u).slice(-1)[0];
const accept = (u: string) => run(answerTieFit, u, {}, { id: M, askId: askOf(u).id, action: 'accept' });
const saved = () => db.t('match_participants').filter((p: any) => p.match_id === M).length;
const seen = (r: any) => `${r.statusCode}:${JSON.stringify(r.body)}`;
const AGES = /\b(36|46|11|\d\d years?)\b|add up|older|younger|birth/;
beforeEach(() => mockNotify.mockClear());
afterEach(() => jest.useRealTimers());

// The re-auditor's probe, as a regression test: her first confirm is the one inherent answer; then she moves her own
// birth date up the years and accepts again. The scans for a 36- and a 46-year-old captain must be identical.
const scan = async (capDob: string) => {
  mk(capDob);
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const first = await accept(KID); // 11 + 36 and 11 + 46 are both under 60: the same one answer
  const out: string[] = [seen(first)];
  for (const y of [2010, 2008, 2006, 2004, 2002, 2000, 1998, 1996, 1994]) {
    setDob(KID, `${y}-01-01`); // she moves her OWN birth date (an adult may)
    out.push(`${y}:${seen(await accept(KID))}`);
  }
  return { out, saved: saved() };
};
test('PROBE aud3 tie setter: after her first confirm, moving her own birth date and accepting again reads nothing of the captain’s', async () => {
  const a = await scan('1990-06-01'); // captain 36
  const b = await scan('1980-06-01'); // captain 46
  expect(a.out).toEqual(b.out);
  expect([a.saved, b.saved]).toEqual([0, 0]);
  expect(a.out.join(' ')).not.toMatch(AGES);
});

test('the moved birth date ends her ask (409, ask over) — one answer per order the captain sets, and he can set it again', async () => {
  mk('1980-06-01');
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  expect((await accept(KID)).statusCode).toBe(400); // her own check: under it
  setDob(KID, '1960-01-01');
  const r = await accept(KID);
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('LINEUP_CHANGED');
  expect(askOf(KID).status).toBe('cancelled');
  expect((await accept(KID)).statusCode).toBe(409); // closed: no more tries on it
  expect(saved()).toBe(0);
  expect(mockNotify.mock.calls.map((c) => JSON.stringify(c)).join(' ')).not.toMatch(AGES);
  // the captain sets the order again: she is asked afresh (her birth date as it is now), and her confirm runs
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  expect(askOf(KID).status).toBe('pending');
  const ok = await accept(KID);
  expect(ok.statusCode).toBe(200);
  expect(saved()).toBe(2);
});

test('her confirm takes the ages on the day the order was set — waiting for the captain’s birthday and trying again gives nothing', async () => {
  const day = async (capDob: string) => {
    jest.useFakeTimers({ now: new Date('2026-06-14T10:00:00Z'), doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'clearImmediate'] });
    mk(capDob, [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 72 }], '2000-01-01'); // Kiran 26
    await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
    const d1 = await accept(KID);
    jest.setSystemTime(new Date('2026-06-16T10:00:00Z')); // two days on: a captain born 15 June is a year older
    const d2 = await accept(KID);
    jest.useRealTimers();
    return { s: [seen(d1), seen(d2)], saved: saved() };
  };
  const june15 = await day('1980-06-15'); // 45 on the day the order was set, 46 two days later: 71 → 72
  const june20 = await day('1980-06-20'); // 45 both days
  expect(june15).toEqual(june20);
  expect(june15.saved).toBe(0);
});

test('a second account in the order moving her own birth date doesn’t let a third player’s confirm re-read the captain’s', async () => {
  // R1: the captain + Puja (a team-mate he added); R2: Xavi + Pavan (shown). Puja confirms (she fits with him), then
  // moves her own birth date; Xavi's confirm would replay the captain + Puja check with her new date.
  const flow = async (capDob: string) => {
    mk(capDob, [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 20 }]);
    await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUP], R2: [XAV, PUB] } });
    const p = await accept(PUP); // 76 + the captain ≥ 80: confirmed, waiting for Xavi
    const tries: string[] = [seen(p)];
    for (const y of [1990, 1985, 1980, 1975, 1970]) {
      setDob(PUP, `${y}-01-01`);
      tries.push(seen(await accept(XAV)));
    }
    return { tries, saved: saved() };
  };
  const a = await flow('1990-06-01'); // captain 36
  const b = await flow('1980-06-01'); // captain 46
  expect(a.tries).toEqual(b.tries);
  expect([a.saved, b.saved]).toEqual([0, 0]);
});
