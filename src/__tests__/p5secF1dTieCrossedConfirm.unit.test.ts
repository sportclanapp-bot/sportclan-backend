/**
 * Phase 5 security F-1d (re-audit round 5 N1, 14 Dec 2026). F-1c made a tie confirm's replay claim its ask by
 * compare-and-set before writing — but a captain's new order landing AFTER the claim and before the replay's write was
 * lost: the replay saved the OLD order over it and the captain was told "Order saved" (the re-auditor's probe
 * aud5ProbeTieWindow is the first two tests). Now the claim is marked until the confirm is done; the setter's own set
 * ends every claim still going through (keeping his order on it); the replay re-checks its claim before writing, and
 * finishes by compare-and-set on it. A confirm crossed before its write writes nothing; one crossed after it puts his
 * newer order back (his set again, as he sent it) and he is told to check the order — never "Order saved".
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUP = id(5); const PUB = id(7); const TA = id(10); const TB = id(11);
let db = fakeDb({});
const win: { atWrite: null | (() => Promise<void>); atAsks: null | { n: number; fn: () => Promise<void> }; asks: number } = { atWrite: null, atAsks: null, asks: 0 };
/** a query whose result arrives only after `fn` ran (another request landing while it is in flight) */
const after = (q: any, fn: () => Promise<void>): any => new Proxy(q, { get: (o: any, k) => {
  if (k === 'then') return (res: any, rej: any) => o.then((v: unknown) => fn().then(() => v)).then(res, rej);
  const v = o[k];
  return typeof v === 'function' ? (...a: unknown[]) => { const out = v.apply(o, a); return out && typeof out === 'object' ? after(out, fn) : out; } : v;
} });
jest.mock('../utils/supabase', () => ({ get supabase() {
  return new Proxy(db.client, { get: (o: any, k) => (k === 'from' ? (t: string) => {
    if (t === 'tie_fit_asks' && win.atAsks && ++win.asks === win.atAsks.n) { const f = win.atAsks.fn; win.atAsks = null; return after(o.from(t), f); }
    return o.from(t);
  } : o[k]) });
} }));
jest.mock('../utils/softDelete', () => { const a = jest.requireActual('../utils/softDelete'); return { ...a, deleteMatching: jest.fn(async (...x: any[]) => { if (win.atWrite) { const f = win.atWrite; win.atWrite = null; await f(); } return (a.deleteMatching as any)(...x); }) }; });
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
    team_members: [CAP, KID, PUP, PUB].map((u, i) => ({ id: id(70 + i), team_id: TA, user_id: u })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: '1980-06-01', show_dob: false },
      { id: KID, name: 'Kiran', username: 'kiran', dob: '1970-01-01', show_dob: false },
      { id: PUP, name: 'Puja', username: 'puja', dob: '1960-01-01', show_dob: false },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 60 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
  win.atWrite = null; win.atAsks = null; win.asks = 0;
  (notifyUsers as jest.Mock).mockClear();
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {} } as any, r);
  return r;
};
const lineup = () => (db.t('match_participants') as any[]).filter((p) => !p.deleted_at).map((p) => p.user_id).sort();
const pending = (u: string) => (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === u && a.status === 'pending');
const titles = () => (notifyUsers as jest.Mock).mock.calls.filter((c) => (c[0] as string[]).includes(CAP)).map((c) => c[1]?.title);
const OLD = { side: 'A', lineup: { R1: [CAP, KID] } };

test('PROBE aud5 window (public partner): the captain’s newer order landing before her write stands; he is told to check, not "Order saved"', async () => {
  mk();
  await run(setTieLineup, CAP, OLD);
  const ask = pending(KID);
  let capR: any = null;
  win.atWrite = async () => { capR = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); };
  const r = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(capR?.statusCode).toBe(200);
  expect(capR?.body).toMatchObject({ ok: true });
  expect(lineup()).toEqual([CAP, PUB].sort()); // his newer order
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('ASK_CLOSED');
  expect(titles()).not.toContain('Order saved');
  expect(titles()).toContain('Check the order');
});

test('PROBE aud5 window (newer order asks a private partner): as if her confirm came first — his newer order still waits for Puja, he is told to check', async () => {
  mk();
  await run(setTieLineup, CAP, OLD);
  const ask = pending(KID);
  win.atWrite = async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUP] } }); };
  const r = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(r.statusCode).toBe(409);
  expect(titles()).not.toContain('Order saved');
  expect(titles()).toContain('Check the order');
  expect(pending(PUP)).toBeDefined(); // his newer order's ask stands
  const p = await run(answerTieFit, PUP, {}, { id: M, askId: pending(PUP).id, action: 'accept' });
  expect(p.body).toMatchObject({ saved: true });
  expect(lineup()).toEqual([CAP, PUP].sort());
});

test('a newer order landing after her claim but before her write: nothing of hers is written, nothing to put back', async () => {
  mk();
  await run(setTieLineup, CAP, OLD);
  const ask = pending(KID);
  // the accept's tie_fit_asks calls: 1 its read, 2 the accepted asks, 3 the claim (the newer set lands as it returns)
  win.atAsks = { n: 3, fn: async () => { await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, PUB] } }); } };
  const r = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(r.statusCode).toBe(409);
  expect(lineup()).toEqual([CAP, PUB].sort());
  expect((db.t('match_participants') as any[]).filter((p) => p.user_id === KID)).toEqual([]); // never written
  expect(titles()).not.toContain('Order saved');
  expect(titles()).not.toContain('Check the order');
});

test('without a race: saved, "Order saved", her confirmation bound and the claim mark gone', async () => {
  mk();
  await run(setTieLineup, CAP, OLD);
  const ask = pending(KID);
  const r = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(r.statusCode).toBe(200);
  expect(lineup()).toEqual([CAP, KID].sort());
  expect(titles()).toEqual(['Order saved']);
  const done = (db.t('tie_fit_asks') as any[]).find((a) => a.id === ask.id);
  expect(done.status).toBe('accepted');
  expect(done.detail.claim).toBeUndefined();
  expect(Object.keys(done.detail.dobs).sort()).toEqual([CAP, KID].sort());
});

// Re-audit round 6 N2: the claim holds only for the ask as her accept read it (`detail->>asked_dob` / `age_on`). The
// captain setting the SAME order again in that window re-binds her ask (her date as it is now): her claim must miss —
// 409, her re-bound ask still waiting — never land on the re-bound ask with the old binding.
test('the same order set again between her read and her claim re-binds her ask: her claim misses, the re-bound ask waits', async () => {
  mk();
  await run(setTieLineup, CAP, OLD);
  const ask = pending(KID);
  const before = ask.detail.asked_dob;
  // tie_fit_asks calls of the accept: 1 its read, 2 the accepted asks (the re-set lands as it returns), 3 the claim
  win.atAsks = { n: 2, fn: async () => {
    (db.t('users').find((u: any) => u.id === KID) as any).dob = '1969-01-01'; // her date moved since her read
    await run(setTieLineup, CAP, OLD); // the same order again: her ask re-bound to her date now
  } };
  const r = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('ASK_CLOSED');
  const now = pending(KID);
  expect(now?.id).toBe(ask.id);
  expect(now.detail.asked_dob).not.toBe(before);
  expect(now.detail.claim).toBeUndefined();
  expect(lineup()).toEqual([]);
});

// SEC-W-3 root fix: an approved date-of-birth change that makes the order fail marks its waiting asks `stale`; one
// marked between her read and her claim makes the claim miss too (never saved on the binding read before the mark).
test('an ask marked stale (an approved change made the order fail) between her read and her claim: her claim misses, nothing saved', async () => {
  mk();
  await run(setTieLineup, CAP, OLD);
  const ask = pending(KID);
  win.atAsks = { n: 2, fn: async () => { ask.detail = { ...ask.detail, stale: new Date().toISOString() }; } };
  const r = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('ASK_CLOSED');
  expect(lineup()).toEqual([]);
});
