/**
 * Phase 5 security F-1d (re-audit round 6 N4, 14 Dec 2026). A captain's set crossing a confirm after its write is put
 * back — but the put-back ran his set in setter mode on HER request: it asked afresh (a player who had answered that
 * set's ask in the milliseconds before got a second ask, bound to her date now — a second answer for one act of his),
 * and it read the dates as they were at the put-back, not as his set read them. And her own write cancelled any ask his
 * crossing set had just made. Now a put-back asks nobody, binds nothing and inserts nothing; it decides on the
 * crossing set's own snapshot (the dates his set read); and a replay's write cancels no ask (only the setter's own set
 * does). Asks come only from the setter's own request.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUP = id(5); const PUB = id(7); const PUB2 = id(8); const TA = id(10); const TB = id(11);
let db = fakeDb({});
/** after the n-th `op` (insert / select) on `table` (counted from arming) resolves, `fn` runs (another request landing then) */
const hook: { table: string | null; op?: 'insert' | 'select' | 'in' | 'maybeSingle'; n?: number; fn?: () => Promise<void>; seen?: number } = { table: null };
let atWrite: null | (() => Promise<void>) = null;
const after = (q: any, fn: () => Promise<void>): any => new Proxy(q, { get: (o: any, k) => {
  if (k === 'then') return (res: any, rej: any) => o.then((v: unknown) => fn().then(() => v)).then(res, rej);
  const v = o[k];
  return typeof v === 'function' ? (...a: unknown[]) => { const out = v.apply(o, a); return out && typeof out === 'object' ? after(out, fn) : out; } : v;
} });
jest.mock('../utils/supabase', () => ({ get supabase() {
  return new Proxy(db.client, { get: (o: any, k) => (k === 'from' ? (t: string) => {
    const b = o.from(t);
    const h = hook as any;
    if (h.table !== t) return b;
    const op = h.op ?? 'insert';
    const orig = b[op];
    b[op] = (...a: unknown[]) => {
      const q = orig(...a);
      if (++h.seen !== h.n) return q;
      const f = h.fn; hook.table = null;
      return after(q, f);
    };
    return b;
  } : o[k]) });
} }));
jest.mock('../utils/softDelete', () => { const a = jest.requireActual('../utils/softDelete'); return { ...a, deleteMatching: jest.fn(async (...x: any[]) => { if (atWrite) { const f = atWrite; atWrite = null; await f(); } return (a.deleteMatching as any)(...x); }) }; });
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';

const mk = () => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [CAP, KID, PUP, PUB, PUB2].map((u, i) => ({ id: id(70 + i), team_id: TA, user_id: u })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: '1980-06-01', show_dob: false },
      { id: KID, name: 'Kiran', username: 'kiran', dob: '1970-01-01', show_dob: false },
      { id: PUP, name: 'Puja', username: 'puja', dob: '1960-01-01', show_dob: false },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true },
      { id: PUB2, name: 'Priya', username: 'priya', dob: '1961-01-01', show_dob: true },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 60 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
  hook.table = null; atWrite = null;
  (notifyUsers as jest.Mock).mockClear();
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {} } as any, r);
  return r;
};
const NAME: Record<string, string> = { [CAP]: 'CAP', [KID]: 'KID', [PUP]: 'PUP', [PUB]: 'PUB', [PUB2]: 'PUB2' };
const lineup = () => (db.t('match_participants') as any[]).map((p) => NAME[p.user_id]).sort().join(',');
const pending = (u: string) => (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === u && a.status === 'pending');
const titles = () => (notifyUsers as jest.Mock).mock.calls.filter((c) => (c[0] as string[]).includes(CAP)).map((c) => c[1]?.title);

const asksOf = (u: string) => (db.t('tie_fit_asks') as any[]).filter((a) => a.user_id === u);

test('a player who answered the crossing set’s ask before the put-back is never asked again', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUP] } }); }; // S2 asks Puja
  // Puja answers S2's ask (declines) as Kiran's write returns — before the put-back
  Object.assign(hook, { table: 'match_participants', op: 'insert', n: 1, seen: 0, fn: async () => { await run(answerTieFit, PUP, {}, { id: M, askId: pending(PUP).id, action: 'decline' }); } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(k.statusCode).toBe(409);
  expect(asksOf(PUP).map((a) => a.status)).toEqual(['declined']); // one ask, one answer — nothing fresh
  expect(lineup()).toBe('CAP,KID'); // S2 can't be put back without Puja: her confirmed order stays
  expect(titles()).toContain('Check the order');
});

test('the put-back decides on the dates the crossing set read — a public date moved since changes nothing, for any captain age', async () => {
  const final: string[] = [];
  for (const capDob of ['1990-06-01', '1970-06-01']) { // 36 and 56
    mk();
    (db.t('users').find((u: any) => u.id === CAP) as any).dob = capDob;
    (db.t('users').find((u: any) => u.id === KID) as any).dob = '1950-01-01';
    await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
    const ask = pending(KID);
    atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); }; // Pavan 66: passes
    // Pavan moves his public date (11 now) before the put-back: 36 + 11 < 60 ≤ 56 + 11
    Object.assign(hook, { table: 'match_participants', op: 'insert', n: 2, seen: 0, fn: async () => { (db.t('users').find((u: any) => u.id === PUB) as any).dob = '2015-01-01'; } });
    const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
    expect(k.statusCode).toBe(409);
    final.push(lineup());
  }
  expect(final).toEqual(['CAP,PUB', 'CAP,PUB']); // his set as it decided, both times
});

test('a confirm’s write cancels no ask: the crossing set’s ask to Puja (made as the confirm wrote) stands, and saves his order', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  // S2 asks Puja right after Kiran's replay re-checked its claim (before its write)
  Object.assign(hook, { table: 'tie_fit_asks', op: 'maybeSingle', n: 2, seen: 0, fn: async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUP] } }); } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(k.statusCode).toBe(409);
  expect(asksOf(PUP)).toHaveLength(1);
  const first = asksOf(PUP)[0];
  expect(first.status).toBe('pending');
  const p = await run(answerTieFit, PUP, {}, { id: M, askId: first.id, action: 'accept' });
  expect(p.body).toMatchObject({ saved: true });
  expect(lineup()).toBe('CAP,PUP');
});

test('SEC-W-3i (re-audit round 7 B1): a put-back whose "pairs N+" numbers aren’t the ones the crossing set checked isn’t put back', async () => {
  mk();
  (db.t('users').find((u: any) => u.id === KID) as any).dob = '1950-01-01';
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); }; // S2: Cap + Pavan 66 at 60
  // the number moved straight in the database before the put-back (as if the lock were bypassed): 60 → 30
  Object.assign(hook, { table: 'match_participants', op: 'insert', n: 2, seen: 0, fn: async () => { (db.t('matches') as any[])[0].rules.tie.rubbers[0].pairAgeMin = 30; } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(k.statusCode).toBe(409);
  expect(lineup()).toBe('CAP,KID'); // not put back: it can't be decided on what the crossing set checked
  expect(titles()).toContain('Check the order');
});

test('SEC-W-3k (re-audit round 7 class sweep): a put-back named by other letters (the toss) than the crossing set isn’t put back', async () => {
  mk();
  (db.t('users').find((u: any) => u.id === KID) as any).dob = '1950-01-01';
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); };
  // a toss written straight in the database before the put-back (as if its lock were bypassed): Lions name X, Y, Z
  Object.assign(hook, { table: 'match_participants', op: 'insert', n: 2, seen: 0, fn: async () => { (db.t('matches') as any[])[0].tie_toss = { how: 'pick', abc: 'B' }; } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(k.statusCode).toBe(409);
  expect(lineup()).toBe('CAP,KID');
});
