/**
 * Phase 5 security SEC-W-3d (re-audit AUDIT_FIXES_2 B1-b, 14 Dec 2026). A team tie's "pairs N+ combined" line-up check
 * read both players' birth dates (show_dob ignored) and answered "Doubles 1 is for pairs 200+ combined, and Cap and
 * Kiran add up to 52." A captain can put any account on their team without its say, pair themself with it and subtract
 * their own age — a stranger's exact age in one request (and a casual tie's rubber limit is the captain's to choose).
 * Now no refusal or notice states or hints anyone else's age or birth date:
 *  - no sum, ever ("… are under it together", as Q15);
 *  - a pair with a birth date that isn't the setter's to read (private, or not on the profile) isn't checked by the
 *    setter — that player confirms the pairing (a tie_fit_asks row): the setter sees the same "Sent — …" whatever the
 *    ages, nothing is saved until they confirm, and their confirm runs the pair's check as their own (refusal to them
 *    alone; saved when it passes).
 * The re-auditor's probe (aud2ProbeTie) is the first test.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUB = id(5); const NODOB = id(6); const TA = id(10); const TB = id(11);
const mockNotify = jest.fn(async () => undefined);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: (...a: unknown[]) => (mockNotify as any)(...a) }));
// eslint-disable-next-line import/first
import { setTieLineup, getTieLineup, answerTieFit } from '../controllers/tieLineup.controller';

const mk = (pairAgeMin: number) => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [TA].flatMap((t) => [CAP, KID, PUB, NODOB].map((u, i) => ({ id: id(70 + i), team_id: t, user_id: u }))),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: '1990-01-01', show_dob: true }, // 36
      { id: KID, name: 'Kiran', username: 'kiran', dob: '2010-03-04', show_dob: false }, // private
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '2010-03-04', show_dob: true }, // shows it
      { id: NODOB, name: 'Neel', username: 'neel', dob: null, show_dob: false },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {} } as any, r);
  return r;
};
const set = (who: string[]) => run(setTieLineup, CAP, { side: 'A', lineup: { R1: who } });
const saved = () => db.t('match_participants').filter((p: any) => p.match_id === M);
const asksOf = (u: string) => db.t('tie_fit_asks').filter((a: any) => a.user_id === u) as any[];
const seen = (r: any) => JSON.stringify({ s: r.statusCode, b: r.body });
beforeEach(() => mockNotify.mockClear());

test('PROBE aud2 tie: a captain pairing himself with a private team-mate reads no age, no sum — the same answer at 200+ and at 20+', async () => {
  mk(200);
  const hi = await set([CAP, KID]);
  const hiSaved = saved().length;
  mk(20);
  const lo = await set([CAP, KID]);
  expect(seen(hi)).not.toMatch(/add up|\b52\b|\b16\b/);
  expect(seen(hi)).toBe(seen(lo));
  expect(hi.statusCode).toBe(200);
  expect(hi.body).toEqual(expect.objectContaining({ confirm_fit: true, saved: false }));
  expect([hiSaved, saved().length]).toEqual([0, 0]); // nothing saved until she confirms
  expect(asksOf(KID)).toHaveLength(1);
});

test('a pair whose birth dates the captain may read (shown, or his own) is checked — and the refusal states no sum', async () => {
  mk(200);
  const r = await set([CAP, PUB]);
  expect(r.statusCode).toBe(400);
  expect(r.body.code).toBe('PAIR_AGE');
  expect(r.body.error).toBe('Doubles 1 is for pairs 200+ combined, and Cap and Pavan are under it together.');
  mk(20);
  expect((await set([CAP, PUB])).statusCode).toBe(200);
  expect(saved()).toHaveLength(2);
});

test('a team-mate with no birth date on a private profile: asked like anyone private — no word about their profile', async () => {
  mk(200);
  const r = await set([CAP, NODOB]);
  expect(r.statusCode).toBe(200);
  expect(seen(r)).not.toMatch(/profile|date of birth/);
  expect(r.body.confirm_fit).toBe(true);
});

test('her confirm runs the pair’s check as her own: under it, told why (alone, no ages), nothing saved; over it, saved', async () => {
  mk(200);
  await set([CAP, KID]);
  const view = await run(getTieLineup, KID);
  const ask = view.body.fit_asks[0];
  expect(ask).toEqual(expect.objectContaining({ side: 'A', rubbers: ['Doubles 1'], partners: ['Cap'] }));
  mockNotify.mockClear();
  const no = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(no.statusCode).toBe(400);
  expect(no.body.error).not.toMatch(/add up|\b52\b|\b16\b|\b36\b/);
  expect(asksOf(KID)[0].status).toBe('pending');
  expect(mockNotify).not.toHaveBeenCalled(); // the captain hears nothing
  expect(saved()).toHaveLength(0);
  mk(40);
  await set([CAP, KID]);
  const ok = await run(answerTieFit, KID, {}, { id: M, askId: asksOf(KID)[0].id, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  expect(saved().map((p: any) => p.user_id).sort()).toEqual([CAP, KID].sort());
  expect(asksOf(KID)[0].status).toBe('accepted');
});

test('a line-up set again replaces a waiting ask: the old one can’t be accepted into the order', async () => {
  mk(40);
  await set([CAP, KID]);
  const stale = asksOf(KID)[0];
  await set([CAP, PUB]); // saved straight away (both readable)
  const late = await run(answerTieFit, KID, {}, { id: M, askId: stale.id, action: 'accept' });
  expect(late.statusCode).toBe(409);
  expect(saved().map((p: any) => p.user_id).sort()).toEqual([CAP, PUB].sort());
});

test('only the player asked can answer, and a decline saves nothing', async () => {
  mk(40);
  await set([CAP, KID]);
  const ask = asksOf(KID)[0];
  expect((await run(answerTieFit, CAP, {}, { id: M, askId: ask.id, action: 'accept' })).statusCode).toBe(404);
  const d = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'decline' });
  expect(d.statusCode).toBe(200);
  expect(asksOf(KID)[0].status).toBe('declined');
  expect(saved()).toHaveLength(0);
});

test('two private players: once one has confirmed, the other’s retries after moving their own birth date read nothing more', async () => {
  const K2 = id(8);
  const two = (k2Dob: string) => {
    mk(40);
    db.t('users').push({ id: K2, name: 'Kavi', username: 'kavi', dob: k2Dob, show_dob: false });
    db.t('team_members').push({ id: id(79), team_id: TA, user_id: K2 });
  };
  const flow = async (k2Retry: string) => {
    two('2015-01-01'); // 11: 16 + 11 < 40
    await set([KID, K2]);
    expect((await run(answerTieFit, KID, {}, { id: M, askId: asksOf(KID)[0].id, action: 'accept' })).body.waiting_for_partner).toBe(true);
    expect((await run(answerTieFit, K2, {}, { id: M, askId: asksOf(K2)[0].id, action: 'accept' })).statusCode).toBe(400); // the pair's check, hers
    (db.t('users').find((u: any) => u.id === K2) as any).dob = k2Retry; // she moves her own birth date
    return run(answerTieFit, K2, {}, { id: M, askId: asksOf(K2)[0].id, action: 'accept' });
  };
  const r23 = await flow('2003-06-01'); const s23 = saved().length; // 16 + 23 < 40
  const r24 = await flow('2002-06-01'); const s24 = saved().length; // 16 + 24 ≥ 40
  expect(seen(r23)).toBe(seen(r24));
  expect([s23, s24]).toEqual([0, 0]); // Kiran is asked again (her partner's birth date changed)
});
