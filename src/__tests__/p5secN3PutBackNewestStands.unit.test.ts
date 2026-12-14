/**
 * Phase 5 security F-1d residual (re-audit round 6 N3, 14 Dec 2026). A captain's set crossing a confirm AFTER its write
 * is put back (his set run again as he sent it). The re-auditor's probe aud6ProbeResidual: S2 crosses her write, then
 * his S3 lands before the put-back — and the put-back of S2 overwrote S3 (S3's ask to Puja cancelled after she was
 * told). Told ("Check the order"), not silent, but lost. Now the put-back runs only while the side still holds what
 * her confirm wrote and nothing newer waits (no pending ask, no confirm going through), and its own write replaces
 * exactly those rows (compare-and-set): his newest order stands. He is still told to check the order.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUP = id(5); const PUB = id(7); const PUB2 = id(8); const TA = id(10); const TB = id(11);
let db = fakeDb({});
/** after the n-th `op` (insert / select) on `table` (counted from arming) resolves, `fn` runs (another request landing then) */
const hook: { table: string | null; op?: 'insert' | 'select' | 'in'; n?: number; fn?: () => Promise<void>; seen?: number } = { table: null };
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

/** S1 = Cap + Kiran (Kiran confirms); S2 = Cap + Pavan lands in her write; S3 lands after her write, before the put-back */
const residual = async (s3: string) => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  const sets: string[] = [];
  atWrite = async () => { const r = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); sets.push(`S2:${r.statusCode}`); };
  // match_participants inserts while she confirms: 1 = S2's (inside her write), 2 = hers — S3 lands as hers returns
  Object.assign(hook, { table: 'match_participants', n: 2, seen: 0, fn: async () => { const r = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, s3] } }); sets.push(`S3:${r.statusCode}${r.body?.confirm_fit ? 'cf' : ''}`); } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  return { k, sets };
};

test('PROBE aud6 residual (S3 saved at once): his newest order S3 stands — the put-back of S2 doesn’t overwrite it', async () => {
  const { k, sets } = await residual(PUB2);
  expect(sets).toEqual(['S2:200', 'S3:200']);
  expect(k.statusCode).toBe(409);
  expect(lineup()).toBe('CAP,PUB2');
  expect(titles()).toContain('Check the order');
  expect(titles()).not.toContain('Order saved');
});

test('PROBE aud6 residual (S3 asks Puja): S3’s ask to Puja stands (never cancelled after she was told); her confirm saves S3', async () => {
  const { k, sets } = await residual(PUP);
  expect(sets).toEqual(['S2:200', 'S3:200cf']);
  expect(k.statusCode).toBe(409);
  expect(pending(PUP)).toBeDefined();
  expect(lineup()).toBe('CAP,KID'); // her confirmed order stands until his newest is confirmed (as if hers came first)
  expect(titles()).toContain('Check the order');
  const p = await run(answerTieFit, PUP, {}, { id: M, askId: pending(PUP).id, action: 'accept' });
  expect(p.body).toMatchObject({ saved: true });
  expect(lineup()).toBe('CAP,PUP');
});

test('kept: with no newer set, the crossed order is still put back (S2 stands, told to check)', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); };
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(k.statusCode).toBe(409);
  expect(lineup()).toBe('CAP,PUB');
  expect(titles()).toContain('Check the order');
});

test('the put-back’s own write is a compare-and-set: a newer set landing after its check, before its write, stands', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); };
  // S3 lands as the put-back check's read of the side's asks returns (the check saw nothing newer waiting)
  Object.assign(hook, { table: 'tie_fit_asks', op: 'in', n: 1, seen: 0, fn: async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB2] } }); } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(hook.table).toBeNull(); // S3 landed
  expect(k.statusCode).toBe(409);
  expect(lineup()).toBe('CAP,PUB2');
});

test('the put-back crosses no confirm: a confirm of his newest order going through as it starts is left to finish', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); };
  // after the check saw nothing waiting: S3 asks Puja, and Puja's confirm of it claims her ask (going through)
  Object.assign(hook, { table: 'tie_fit_asks', op: 'in', n: 1, seen: 0, fn: async () => {
    await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUP] } });
    const a = pending(PUP); a.status = 'accepted'; a.detail = { ...a.detail, claim: 'puja-going-through' };
  } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(k.statusCode).toBe(409);
  const pup = (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === PUP);
  expect(pup.status).toBe('accepted');
  expect(pup.detail.claim).toBe('puja-going-through');
  expect(pup.detail.crossed).toBeUndefined();
});

test('the put-back cancels no ask: his newest order asking Puja after the check keeps its ask', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); };
  Object.assign(hook, { table: 'tie_fit_asks', op: 'in', n: 1, seen: 0, fn: async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUP] } }); } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(k.statusCode).toBe(409);
  expect(pending(PUP)).toBeDefined();
  const p = await run(answerTieFit, PUP, {}, { id: M, askId: pending(PUP).id, action: 'accept' });
  expect(p.body).toMatchObject({ saved: true });
  expect(lineup()).toBe('CAP,PUP');
});

test('the compare-and-set holds without the archive function too (before migration 147: a plain delete)', async () => {
  mk();
  (db.client as any).rpc = async () => ({ data: null, error: { code: 'PGRST202', message: 'no function' } });
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = pending(KID);
  atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); };
  Object.assign(hook, { table: 'tie_fit_asks', op: 'in', n: 1, seen: 0, fn: async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB2] } }); } });
  const k = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(k.statusCode).toBe(409);
  expect(lineup()).toBe('CAP,PUB2');
});
