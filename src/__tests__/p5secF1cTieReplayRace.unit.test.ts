/**
 * Phase 5 security F-1c, the tie order's analogue (found in the round-4 class sweep, 14 Dec 2026). An order set again
 * cancels the waiting pairing confirms (SEC-W-3d) — but a confirm whose replay was already running when the captain set
 * the new order went on: it cancelled the new order's asks and saved the OLD order over the new one, and the captain
 * was told "Order saved". Now the replay claims its ask by compare-and-set before it writes anything: an order set again
 * meanwhile (its ask no longer waiting) wins, and the confirm writes nothing (409 ASK_CLOSED: her card goes).
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const PUB = id(7); const TA = id(10); const TB = id(11);
let db = fakeDb({});
const hook: { onFrom: ((t: string) => void) | null } = { onFrom: null };
jest.mock('../utils/supabase', () => ({ get supabase() {
  return new Proxy(db.client, { get: (o: any, k) => (k === 'from' ? (t: string) => { if (hook.onFrom) hook.onFrom(t); return o.from(t); } : o[k]) });
} }));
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
    team_members: [CAP, KID, PUB].map((u, i) => ({ id: id(70 + i), team_id: TA, user_id: u })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: '1980-06-01', show_dob: false },
      { id: KID, name: 'Kiran', username: 'kiran', dob: '1970-01-01', show_dob: false },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 60 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {} } as any, r);
  return r;
};
const lineup = () => (db.t('match_participants') as any[]).map((p) => p.user_id).sort();

test('her confirm’s replay racing the captain’s new order: the new order stands, the old one isn’t saved over it', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } }); // Kiran's birth date is private: she is asked
  const ask = (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === KID && a.status === 'pending');
  (notifyUsers as jest.Mock).mockClear();
  let fired = false;
  // while her replay runs, the captain sets another order (Pavan shows his date: nothing to ask, saved at once)
  hook.onFrom = (t) => {
    if (t === 'team_members' && !fired) {
      fired = true;
      for (const a of db.t('tie_fit_asks') as any[]) if (a.status === 'pending') a.status = 'cancelled';
      db.t('match_participants').push({ id: id(90), match_id: M, user_id: CAP, team_side: 'A', role: 'tie:R1' }, { id: id(91), match_id: M, user_id: PUB, team_side: 'A', role: 'tie:R1' });
    }
  };
  const r = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  hook.onFrom = null;
  expect(fired).toBe(true);
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('ASK_CLOSED');
  expect(lineup()).toEqual([CAP, PUB].sort()); // the captain's newer order
  expect((notifyUsers as jest.Mock).mock.calls.map((c) => c[1]?.title)).not.toContain('Order saved');
});

test('without a race her confirm still saves the order and binds her confirmation', async () => {
  mk();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
  const ask = (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === KID && a.status === 'pending');
  const r = await run(answerTieFit, KID, {}, { id: M, askId: ask.id, action: 'accept' });
  expect(r.statusCode).toBe(200);
  expect(lineup()).toEqual([CAP, KID].sort());
  const done = (db.t('tie_fit_asks') as any[]).find((a) => a.id === ask.id);
  expect(done.status).toBe('accepted');
  expect(Object.keys(done.detail.dobs).sort()).toEqual([CAP, KID].sort());
});
