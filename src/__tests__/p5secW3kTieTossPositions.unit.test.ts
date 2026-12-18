/**
 * Phase 5 security SEC-W-3k (re-audit round 7 class sweep, 14 Dec 2026). In a tie played by positions (A, B, C v X, Y,
 * Z) a pairs-N+ doubles can be a pair of positions. Who names A, B, C is the toss, and the toss could still be recorded
 * — or recorded again — while a side's order waited for a confirm (only a SAVED order held it). The replay then
 * expanded the order's positions by the new letters: a pair the setter never checked (the private captain and a
 * public teammate, both in his set's snapshot) was checked on the confirm, and whether the order saved or lapsed was
 * one bit of the captain's age at a toss of the official's choosing. Moving a position rubber's positions in the rules
 * (the numbers unchanged) did the same. Now: the toss is refused once any ask exists (a failed read counts as given),
 * the positions of a pairs-N+ match lock with its number, and the set stores the letters it named by (`set_letters`):
 * a replay or put-back named by other letters takes the neutral branch before any check runs.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const K = id(4); const PUB = id(7); const TA = id(10); const TB = id(11); const CRE = id(50);
let db = fakeDb({});
const failing = new Set<string>();
const client = () => ({
  ...db.client,
  from: (name: string) => {
    const b = db.client.from(name);
    if (!failing.has(name)) return b;
    const p: any = new Proxy(b, { get(t: any, k) { if (k === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: null, error: { message: 'read failed' } })); const v = t[k]; return typeof v === 'function' ? (...a: unknown[]) => { v.apply(t, a); return p; } : v; } });
    return p;
  },
});
jest.mock('../utils/supabase', () => ({ get supabase() { return client(); } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's-tt', slug: 'table_tennis', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit, setTieToss } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { updateMatch } from '../controllers/matches.controller';

/** R1: a pairs-80+ doubles by positions — A side 1 + 2, X side 1 + 3; R2: pairs 1+, A side 3 + 1, X side 2 + 1 */
const RUBBERS = (r1b: number[] = [1, 3]) => [
  { key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80, a: [1, 2], b: r1b },
  { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 1, a: [3, 1], b: [2, 1] },
];
const mk = (capDob: string) => {
  failing.clear();
  db = fakeDb({
    sports: [{ id: 's-tt', slug: 'table_tennis', name: 'Table tennis', is_active: true }],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [[CAP, 'captain'], [K, 'player'], [PUB, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: capDob, show_dob: false },
      { id: K, name: 'Kiran', username: 'kiran', dob: '1980-01-01', show_dob: false },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1986-01-01', show_dob: true }, // 40
    ],
    match_events: [], match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], tournament_invites: [],
    matches: [{ id: M, sport_id: 's-tt', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: RUBBERS(), win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, scorer_id: null, created_by: CRE, tie_toss: null, is_open: false, format: null, overs: null, is_ranked: false }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};
const pending = (u: string) => (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === u && a.status === 'pending');
const ORDER = { side: 'A', positions: { 1: CAP, 2: K, 3: PUB } }; // A side: R1 = Cap + Kiran (Kiran asked), R2 = Pavan + Cap (checked: passes)

/** the toss flips after the set (Lions name X, Y, Z): R1 would be Cap + Pavan — never checked by Cap's set */
const scan = async (capDob: string, how: 'route' | 'db') => {
  mk(capDob);
  const set = await run(setTieLineup, CAP, ORDER);
  const toss = how === 'route'
    ? (await run(setTieToss, CRE, { how: 'pick', abc: 'B' })).statusCode
    : ((db.t('matches') as any[])[0].tie_toss = { how: 'pick', abc: 'B', at: new Date().toISOString(), by: CRE }, 'db');
  const k = await run(answerTieFit, K, {}, { id: M, askId: pending(K).id, action: 'accept' });
  return `set:${set.statusCode}${set.body?.confirm_fit ? 'cf' : ''} toss:${toss} kiran:${k.statusCode}/${k.body?.saved} saved=${db.t('match_participants').length}`;
};

test('the toss is refused once an order waits for a confirm; the confirm then decides on the pairs the set checked', async () => {
  const a = await scan('1990-06-01', 'route'); const b = await scan('1980-06-01', 'route');
  expect(a).toBe(b);
  expect(a).toBe('set:200cf toss:409 kiran:200/true saved=3');
});

test('defence in depth: a toss written straight in the database after the set — the replay takes the neutral branch, for any captain age', async () => {
  const a = await scan('1990-06-01', 'db'); const b = await scan('1980-06-01', 'db'); // Cap 36 / 46 + Pavan 40 against 80
  expect(a).toBe(b);
  expect(a).toBe('set:200cf toss:db kiran:200/false saved=0');
});

test('a failed read of the asks holds the toss', async () => {
  mk('1980-06-01');
  failing.add('tie_fit_asks');
  const r = await run(setTieToss, CRE, { how: 'pick', abc: 'B' });
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('LINEUP_GIVEN');
});

test('kept: before any order the toss is recorded', async () => {
  mk('1980-06-01');
  const r = await run(setTieToss, CRE, { how: 'pick', abc: 'B' });
  expect(r.statusCode).toBe(200);
});

test('the positions of a pairs-N+ match lock with its number (the same number, other positions → 409)', async () => {
  mk('1980-06-01');
  await run(setTieLineup, CAP, ORDER);
  const r = await run(updateMatch, CRE, { rules: { tie: { rubbers: RUBBERS([2, 3]), win: 'first' } } });
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('TIE_RULES_LOCKED');
  expect(pending(K).detail.set_rules).toEqual({ R1: { n: 80, a: [1, 2], b: [1, 3] }, R2: { n: 1, a: [3, 1], b: [2, 1] } });
  expect(pending(K).detail.set_letters).toBe('A');
});
