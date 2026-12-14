/**
 * Phase 5 security SEC-W-3i (re-audit round 7 B1, 14 Dec 2026). A tie's "pairs N+ combined" number wasn't fixed with
 * the order: the tie's creator, umpire or organiser could change it after the private captain's set (PATCH
 * /matches/:id { rules }, open until the first scoring event). A replay then checked the captain's snapshotted date
 * against the number as it was NOW, and a refusal left the asked partner's ask open — so a puppet's retries, with the
 * number moved between them, read the private captain's age to the year (aud7ProbeThresholdRetry); with no retry, one
 * bit per set at a number chosen after it (aud7 probe T).
 * Now: (1) the numbers lock once an order or ask exists (409 TIE_RULES_LOCKED; a failed read counts as locked);
 * (2) the setter's set stores the numbers it checked with the order (`set_rules`), and a replay or put-back whose
 * numbers differ takes the neutral "needs setting again" branch before any check runs (defence in depth: the probes
 * below move the number straight in the database, as if the lock were bypassed).
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const Z = id(6); const PUB = id(7); const K = id(8); const TA = id(10); const TB = id(11); const CRE = id(50);
let db = fakeDb({});
const failing = new Set<string>();
/** a client whose reads of the named tables fail */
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
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's-bd', slug: 'badminton', is_active: true })) }));
const told: Array<{ to: string[]; title: string }> = [];
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async (to: string[], n: { title: string }) => { told.push({ to, title: n.title }); }) }));
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { updateMatch } from '../controllers/matches.controller';

const rules = (n: number, label = 'Doubles 1') => ({ tie: { rubbers: [{ key: 'R1', label, players: 2, pairAgeMin: n }, { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 20 }], win: 'first' } });
const mk = (capDob: string, kDob = '1980-01-01') => {
  failing.clear(); told.length = 0;
  db = fakeDb({
    sports: [{ id: 's-bd', slug: 'badminton', name: 'Badminton', is_active: true }],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [[CAP, 'captain'], [Z, 'player'], [PUB, 'player'], [K, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: capDob, show_dob: false },
      { id: Z, name: 'Zed', username: 'zed', dob: '1960-01-01', show_dob: true },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true },
      { id: K, name: 'Kiran', username: 'kiran', dob: kDob, show_dob: false },
    ],
    match_events: [], match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], tournament_invites: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: rules(40), team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, scorer_id: null, created_by: CRE, tie_toss: null, is_open: false, format: null, overs: null, is_ranked: false }],
  });
};
/** the number moved straight in the database (as if the lock were bypassed) */
const setMin = (n: number) => { (db.t('matches') as any[])[0].rules.tie.rubbers[0].pairAgeMin = n; };
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};
const pending = (u: string) => (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === u && a.status === 'pending');
const storedMin = () => (db.t('matches') as any[])[0].rules?.tie?.rubbers?.[0]?.pairAgeMin;

/** aud7 probe T2: the captain pairs himself with Kiran (private — the attacker's puppet), who is asked; the number moves between her accepts */
const scanT2 = async (capDob: string) => {
  mk(capDob);
  const set = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, K], R2: [Z, PUB] } });
  const out = [`set:${set.statusCode}${set.body?.confirm_fit ? 'cf' : ''}`];
  const askId = pending(K)?.id;
  for (const n of [110, 100, 90, 80, 70]) {
    if (!pending(K)) { out.push(`N${n}:no-ask`); break; }
    setMin(n);
    const k = await run(answerTieFit, K, {}, { id: M, askId: pending(K).id, action: 'accept' });
    out.push(`N${n}:${k.statusCode}${k.body?.saved === false ? '/unsaved' : ''}`);
    if (k.statusCode === 200) break;
  }
  setMin(70); // and once more on the same ask: it is over
  out.push(`again:${(await run(answerTieFit, K, {}, { id: M, askId, action: 'accept' })).statusCode}`);
  return `${out.join(' ')} saved=${db.t('match_participants').length} capTold=${told.filter((t) => t.to.includes(CAP)).map((t) => t.title).join('|')}`;
};

test('aud7 probe T2 (regression): moving the number between the asked partner\'s retries reads nothing of the private captain', async () => {
  const a = await scanT2('1990-06-01'); // captain 36
  const b = await scanT2('1980-06-01'); // captain 46
  expect(a).toBe(b);
  expect(a).toBe('set:200cf N110:200/unsaved again:409 saved=0 capTold=Set the order again');
});

test('aud7 probe T (regression): a number moved after the private captain\'s set doesn\'t decide the last confirm', async () => {
  const scan = async (capDob: string) => {
    mk(capDob, '1960-01-01');
    const set = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, Z], R2: [K, PUB] } }); // Cap + public Zed pass at 40; Kiran asked
    setMin(105);
    const k = await run(answerTieFit, K, {}, { id: M, askId: pending(K).id, action: 'accept' });
    return `set:${set.statusCode}${set.body?.confirm_fit ? 'cf' : ''} kiran:${k.statusCode}/${k.body?.saved} saved=${db.t('match_participants').length} capTold=${told.filter((t) => t.to.includes(CAP)).length}`;
  };
  const a = await scan('1990-06-01'); const b = await scan('1980-06-01');
  expect(a).toBe(b);
  expect(a).toBe('set:200cf kiran:200/false saved=0 capTold=1');
});

test('kept: the number unchanged, the asked partner\'s confirm saves the order (the set stores the numbers it checked)', async () => {
  mk('1980-06-01');
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, K], R2: [Z, PUB] } });
  expect(pending(K).detail.set_rules).toEqual({ R1: 40, R2: 20 });
  const k = await run(answerTieFit, K, {}, { id: M, askId: pending(K).id, action: 'accept' });
  expect(k.body).toMatchObject({ ok: true, saved: true });
  expect(db.t('match_participants').length).toBe(4);
});

test('the numbers lock once an ask exists: PATCH rules → 409 TIE_RULES_LOCKED, nothing stored', async () => {
  mk('1980-06-01');
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, K], R2: [Z, PUB] } });
  const r = await run(updateMatch, CRE, { rules: rules(105) });
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('TIE_RULES_LOCKED');
  expect(storedMin()).toBe(40);
  // an ask answered (any status) keeps it locked
  (db.t('tie_fit_asks') as any[]).forEach((a) => { a.status = 'declined'; });
  expect((await run(updateMatch, CRE, { rules: rules(105) })).body.code).toBe('TIE_RULES_LOCKED');
});

test('the numbers lock once a side\'s order is saved', async () => {
  mk('1980-06-01');
  db.t('match_participants').push({ id: id(80), match_id: M, user_id: Z, team_side: 'A', role: 'tie:R1' }, { id: id(81), match_id: M, user_id: PUB, team_side: 'A', role: 'tie:R1' });
  const r = await run(updateMatch, CRE, { rules: rules(30) });
  expect(r.body.code).toBe('TIE_RULES_LOCKED');
  expect(storedMin()).toBe(40);
});

test('a failed read of the asks counts as locked', async () => {
  mk('1980-06-01');
  failing.add('tie_fit_asks');
  const r = await run(updateMatch, CRE, { rules: rules(105) });
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('TIE_RULES_LOCKED');
  expect(storedMin()).toBe(40);
});

test('kept: before any order the numbers change; after one, a change that keeps the numbers goes through', async () => {
  mk('1980-06-01');
  const before = await run(updateMatch, CRE, { rules: rules(60) });
  expect(before.statusCode).toBe(200);
  expect(storedMin()).toBe(60);
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, K], R2: [Z, PUB] } });
  const same = await run(updateMatch, CRE, { rules: rules(60, 'First doubles') });
  expect(same.statusCode).toBe(200);
  expect((db.t('matches') as any[])[0].rules.tie.rubbers[0].label).toBe('First doubles');
});
