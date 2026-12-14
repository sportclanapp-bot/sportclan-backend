/**
 * Phase 5 security, re-audit round 8 N5 — the tie-side test gaps the round-8 auditor's surviving mutants showed:
 *  - B1-y: a replay of an ask with NO `set_rules` (an ask made before SEC-W-3i) must lapse — it did (canon(null) differs),
 *    untested;
 *  - 3k-y: the same for an ask with no `set_letters` (SEC-W-3k);
 *  - 3k-x: the toss is held by ANY ask of the match, answered ones too — not only waiting ones.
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

const { notifyUsers } = jest.requireMock('../utils/notify') as { notifyUsers: jest.Mock };
const told = () => notifyUsers.mock.calls.filter((c) => c[1]?.title === 'Set the order again').length;

const confirmWithout = async (key: 'set_rules' | 'set_letters' | null, capDob: string) => {
  mk(capDob); notifyUsers.mockClear();
  const set = await run(setTieLineup, CAP, ORDER);
  expect(set.body?.confirm_fit).toBe(true);
  if (key) delete pending(K).detail[key]; // as an ask made before that key was stored
  const k = await run(answerTieFit, K, {}, { id: M, askId: pending(K).id, action: 'accept' });
  return `kiran:${k.statusCode}/${k.body?.saved} saved=${db.t('match_participants').length} told=${told()}`;
};

test('B1-y: a replay of an ask with no stored numbers (set_rules) lapses before any check — the same for any captain age', async () => {
  const a = await confirmWithout('set_rules', '1990-06-01'); const b = await confirmWithout('set_rules', '1980-06-01');
  expect(a).toBe('kiran:200/false saved=0 told=1');
  expect(b).toBe(a);
});

test('3k-y: a replay of an ask with no stored letters (set_letters) lapses before any check — the same for any captain age', async () => {
  const a = await confirmWithout('set_letters', '1990-06-01'); const b = await confirmWithout('set_letters', '1980-06-01');
  expect(a).toBe('kiran:200/false saved=0 told=1');
  expect(b).toBe(a);
});

test('kept: with both stored, her confirm saves the order', async () => {
  expect(await confirmWithout(null, '1990-06-01')).toBe('kiran:200/true saved=3 told=0');
});

test('3k-x: an answered ask (declined, nothing saved) still holds the toss', async () => {
  mk('1990-06-01');
  await run(setTieLineup, CAP, ORDER);
  const d = await run(answerTieFit, K, {}, { id: M, askId: pending(K).id, action: 'decline' });
  expect(d.statusCode).toBe(200);
  expect((db.t('tie_fit_asks') as any[]).some((a) => a.status === 'pending')).toBe(false);
  expect(db.t('match_participants')).toEqual([]);
  const toss = await run(setTieToss, CRE, { how: 'pick', abc: 'B' });
  expect(`${toss.statusCode}:${toss.body?.code}`).toBe('409:LINEUP_GIVEN');
});
