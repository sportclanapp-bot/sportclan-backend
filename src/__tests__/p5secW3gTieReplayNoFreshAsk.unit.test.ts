/**
 * Phase 5 security SEC-W-3g (re-audit round 5 G1, 14 Dec 2026). SEC-W-3e bound a tie pairing's ask to the asked
 * player's birth date when the order was set, and SEC-W-3f made each decision use one read — but a REPLAY (another
 * player's confirm running the setter's order) still asked afresh any player whose consent had lapsed by her own act
 * (a confirmation lapsed because she moved her own birth date, a decline, a date made private since), bound to the
 * date she has NOW. Two team accounts of one person in one order took turns: Puja moves her date, Kiran's confirm
 * re-asks Puja; Kiran moves hers, Puja's confirm re-asks Kiran at the new date — each lap one more yes / no on the
 * private captain's age, with no act of his (the re-auditor's probe aud5ProbeTiePingPong is the first test).
 * Now a replay never asks anyone afresh nor binds an ask again: the players still asked about this order stay asked;
 * one whose consent lapsed isn't asked — the confirm is recorded, nothing is saved, and the setter is told the order
 * needs setting again (no name, age or reason). Only the setter's own set asks afresh: one answer per act of his.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUP = id(5); const PUB = id(7); const TA = id(10); const TB = id(11);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';

const RUBBERS = [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 20 }];
const mk = (capDob: string, pupShows = false) => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [CAP, KID, PUP, PUB].map((u, i) => ({ id: id(70 + i), team_id: TA, user_id: u })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: capDob, show_dob: false }, // the secret
      { id: KID, name: 'Kiran', username: 'kiran', dob: '1950-01-01', show_dob: false },
      { id: PUP, name: 'Puja', username: 'puja', dob: '1950-01-01', show_dob: pupShows }, // Kiran's second account
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: RUBBERS, win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
  (notifyUsers as jest.Mock).mockClear();
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {} } as any, r);
  return r;
};
const ORDER = { side: 'A', lineup: { R1: [CAP, KID], R2: [PUP, PUB] } };
const setDob = (u: string, dob: string) => { (db.t('users').find((x: any) => x.id === u) as any).dob = dob; };
const setShows = (u: string, v: boolean) => { (db.t('users').find((x: any) => x.id === u) as any).show_dob = v; };
const pending = (u: string) => (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === u && a.status === 'pending');
const answer = (u: string, action = 'accept') => run(answerTieFit, u, {}, { id: M, askId: pending(u).id, action });
const saved = () => db.t('match_participants').length;
const asksOf = (u: string) => (db.t('tie_fit_asks') as any[]).filter((a) => a.user_id === u).length;
const toCaptain = () => (notifyUsers as jest.Mock).mock.calls.filter((c) => (c[0] as string[]).includes(CAP)).map((c) => `${c[1]?.title}|${c[1]?.body}`);

// The re-auditor's probe (aud5ProbeTiePingPong), as a regression test. LEAK if a 36- and a 46-year-old captain give
// different scans (Kiran's age steps 76 → 66 → 56 → 46 → 36 → 26).
const scan = async (capDob: string) => {
  mk(capDob);
  await run(setTieLineup, CAP, ORDER);
  const out: string[] = [];
  let pupYear = 1950;
  out.push(`p0:${(await answer(PUP)).statusCode}`); // the second account confirms first (its own rubber)
  for (const y of [1950, 1960, 1970, 1980, 1990, 2000, 2010]) {
    if (!pending(KID)) { out.push(`${y}:no-ask`); break; }
    setDob(PUP, `${++pupYear}-01-01`); // her second account moves its own date (its confirmation lapses)
    const k = await answer(KID);
    out.push(`${y}:${k.statusCode}`);
    if (k.statusCode !== 200) break;
    setDob(KID, `${y + 10}-01-01`); // her own next date (her confirmation lapses)
    if (!pending(PUP)) { out.push('pup:no-ask'); break; }
    const p = await answer(PUP);
    out.push(`p:${p.statusCode}`);
  }
  return out.join(' ') + ` saved=${saved()}`;
};
test('PROBE aud5 tie ping-pong: two accounts moving their own dates in turn read nothing more of the captain’s age', async () => {
  const a = await scan('1990-06-01'); // captain 36
  const b = await scan('1980-06-01'); // captain 46
  expect(a).toBe(b);
  expect(a).toMatch(/saved=0$/);
  expect(asksOf(KID)).toBe(1); // asked once — by the captain's set
  expect(asksOf(PUP)).toBe(1);
});

test('a lapsed confirmation: her confirm is recorded, nobody is asked afresh, the setter is told to set the order again', async () => {
  mk('1980-06-01');
  await run(setTieLineup, CAP, ORDER);
  expect((await answer(PUP)).statusCode).toBe(200);
  setDob(PUP, '1951-01-01'); // Puja's confirmation lapses
  (notifyUsers as jest.Mock).mockClear();
  const k = await answer(KID);
  expect(k.statusCode).toBe(200);
  expect(k.body).toMatchObject({ status: 'accepted', saved: false, waiting_for_partner: true });
  expect(pending(PUP)).toBeUndefined(); // no fresh ask
  expect(asksOf(PUP)).toBe(1);
  expect(saved()).toBe(0);
  const told = toCaptain();
  expect(told).toEqual(['Set the order again|The order for Lions vs Tigers needs setting again before it can be saved.']);
  expect(told[0]).not.toMatch(/Puja|Kiran|age|birth|\d/);
});

test('the decline variant: a declined player isn’t asked again by a team-mate’s confirm', async () => {
  mk('1980-06-01');
  await run(setTieLineup, CAP, ORDER);
  expect((await answer(PUP, 'decline')).statusCode).toBe(200);
  (notifyUsers as jest.Mock).mockClear();
  const k = await answer(KID);
  expect(k.statusCode).toBe(200);
  expect(pending(PUP)).toBeUndefined();
  expect(asksOf(PUP)).toBe(1);
  expect(saved()).toBe(0);
  expect(toCaptain()).toEqual(['Set the order again|The order for Lions vs Tigers needs setting again before it can be saved.']);
});

// SEC-W-3h (round 6, Dipak's root fix): a replay checks on the dates the setter's set read — hers was public then, so
// the snapshot decides (as his set did) and her moving it since changes nothing; she is still never asked.
test('public at the set, then made private and moved: not asked by a team-mate’s confirm (the set’s snapshot decides)', async () => {
  mk('1980-06-01', true);
  await run(setTieLineup, CAP, ORDER);
  expect(pending(PUP)).toBeUndefined(); // her date showed: nothing to ask
  setShows(PUP, false); setDob(PUP, '1999-01-01');
  const k = await answer(KID);
  expect(k.statusCode).toBe(200);
  expect(pending(PUP)).toBeUndefined();
  expect(asksOf(PUP)).toBe(0);
  expect(saved()).toBe(4);
  expect(toCaptain().map((x) => x.split('|')[0])).toEqual(['Order saved']);
});

test('kept: two private players who both confirm save the order; the captain setting it again asks afresh', async () => {
  mk('1980-06-01');
  await run(setTieLineup, CAP, ORDER);
  const p = await answer(PUP);
  expect(p.body).toMatchObject({ saved: false, waiting_for_partner: true });
  expect(toCaptain()).not.toContain('Set the order again|The order for Lions vs Tigers needs setting again before it can be saved.');
  const k = await answer(KID);
  expect(k.body).toMatchObject({ saved: true });
  expect(saved()).toBe(4);
  // a lapse, then the captain's own set: Puja is asked afresh (his act), and her confirm saves it
  mk('1980-06-01');
  await run(setTieLineup, CAP, ORDER);
  await answer(PUP);
  setDob(PUP, '1951-01-01');
  await answer(KID);
  expect(pending(PUP)).toBeUndefined();
  await run(setTieLineup, CAP, ORDER);
  expect(pending(PUP)).toBeDefined();
  expect((await answer(PUP)).body).toMatchObject({ saved: true });
  expect(saved()).toBe(4);
});
