/**
 * Phase 5 security, re-audit round 8 N6: an approved date-of-birth change re-checks BEFORE the date is written, and the
 * person is told last. The order was "write the date → tell the person → re-check": anyone's check in between found
 * a confirmation standing on the old date next to the new one (the window round-8 E2 rode on), and a failed re-check left
 * the new date written with nothing lapsed (E3). Now: first pass (reads no date) → write → a second pass for anything
 * made in between (nothing told twice) → the person's notice. A first pass that fails changes nothing: the request
 * waits again.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const P = id(6); const PUB = id(7); const TA = id(10); const TB = id(11); const EV = id(20);
const ADMIN = id(99);
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
const events: string[] = [];
let failInvitesUpdate = false;
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() {
  return { ...db.client, from: (t: string) => {
    const b = db.client.from(t);
    const up = b.update;
    b.update = (...a: unknown[]) => {
      const set = a[0] as Record<string, any>;
      if (t === 'users' && set?.dob) events.push('write-dob');
      if (t === 'tournament_invites' && set?.options?.lapsed) events.push('lapse');
      if (t === 'tie_fit_asks' && set?.detail?.stale) events.push('stale');
      const q = up(...a);
      if (t === 'tournament_invites' && failInvitesUpdate) q.then = (res: any) => Promise.resolve(res({ data: null, error: { message: 'boom' } }));
      return q;
    };
    return b;
  } };
} }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async (_to: string[], n: { title: string }) => { events.push(`notify:${n.title}`); }) }));
// eslint-disable-next-line import/first
import { setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest } from '../controllers/dobChange.controller';
// eslint-disable-next-line import/first
import { dobPrint } from '../utils/eligibilityLock';

const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
const mk = () => {
  events.length = 0; failInvitesUpdate = false;
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [[CAP, 'captain'], [KID, 'player'], [P, 'player'], [PUB, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
    users: [CAP, KID, P, PUB].map((u) => ({ id: u, name: u.slice(-2), username: u.slice(-2), dob: u === KID ? '1950-01-01' : '1960-01-01', show_dob: u !== KID, created_at: OLD })),
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], dob_change_requests: [], match_events: [], tournament_squads: [],
    tournament_invites: [{ id: id(50), kind: 'eligibility', tournament_id: EV, user_id: KID, invited_by: KID, status: 'accepted', options: { own: dobPrint(EV, KID, '1950-01-01') } }],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null, is_ranked: false, format: null, overs: null, scorer_id: null }],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn(), locals: {} }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};
const kidDob = () => (db.t('users') as any[]).find((u) => u.id === KID).dob;
const request = async () => (await run(requestDobChange, KID, { dob: '1951-01-01' }, {})).body.pending.id as string;

test('the re-check runs before the date is written; the person is told last', async () => {
  mk();
  const set = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [KID, P], R2: [CAP, PUB] } }); // Kiran private: asked
  expect(set.body?.confirm_fit).toBe(true);
  events.length = 0;
  const ap = await run(adminDecideDobRequest, ADMIN, {}, { id: await request(), action: 'approve' });
  expect(ap.body).toEqual({ ok: true, status: 'approved' });
  const w = events.indexOf('write-dob');
  expect(w).toBeGreaterThan(-1);
  expect(events.indexOf('lapse')).toBeGreaterThan(-1);
  expect(events.indexOf('lapse')).toBeLessThan(w);
  expect(events.indexOf('stale')).toBeLessThan(w);
  expect(events.indexOf('stale')).toBeGreaterThan(-1);
  expect(events[events.length - 1]).toBe('notify:Date of birth changed');
  // the captains told once (the second pass finds the order already marked)
  expect(events.filter((e) => e === 'notify:Set the order again')).toHaveLength(1);
  expect(kidDob()).toBe('1951-01-01');
});

test('a first pass that fails changes nothing: the date stays, the request waits again; approving again does it all', async () => {
  mk();
  const rq = await request();
  failInvitesUpdate = true;
  const ap = await run(adminDecideDobRequest, ADMIN, {}, { id: rq, action: 'approve' });
  failInvitesUpdate = false;
  expect(`${ap.statusCode}:${ap.body?.code}`).toBe('500:RECHECK_UNFINISHED');
  expect(kidDob()).toBe('1950-01-01');
  expect((db.t('dob_change_requests') as any[]).find((r) => r.id === rq).status).toBe('pending');
  expect(events.filter((e) => e.startsWith('notify:Date of birth'))).toEqual([]);
  const again = await run(adminDecideDobRequest, ADMIN, {}, { id: rq, action: 'approve' });
  expect(again.body).toEqual({ ok: true, status: 'approved' });
  expect(kidDob()).toBe('1951-01-01');
  expect((db.t('tournament_invites') as any[])[0].options.lapsed).toEqual(expect.any(String));
});

test('an order set between the first pass and the write is caught by the second pass', async () => {
  mk();
  const rq = await request();
  // the captain sets an order pairing Kiran right after the first pass (as the date write starts)
  const realFrom = db.client.from;
  let done = false;
  (db.client as any).from = (t: string) => {
    const b = realFrom(t);
    if (t === 'users' && !done) {
      const up = b.update;
      b.update = (...a: unknown[]) => { const q = up(...a); if ((a[0] as any)?.dob) { done = true; const then = q.then.bind(q); q.then = async (res: any, rej: any) => { (db.client as any).from = realFrom; (db.t('users').find((u: any) => u.id === KID) as any).show_dob = true; await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [KID, P], R2: [CAP, PUB] } }); (db.t('users').find((u: any) => u.id === KID) as any).show_dob = false; return then(res, rej); }; } return q; };
    }
    return b;
  };
  const ap = await run(adminDecideDobRequest, ADMIN, {}, { id: rq, action: 'approve' });
  (db.client as any).from = realFrom;
  expect(ap.body).toEqual({ ok: true, status: 'approved' });
  // the order saved on the old date in that window was cleared by the second pass, its captains told
  expect((db.t('match_participants') as any[]).filter((r) => r.team_side === 'A')).toEqual([]);
  expect(events.filter((e) => e === 'notify:Set the order again')).toHaveLength(1);
  // and the person hears it only after that second pass
  expect(events[events.length - 1]).toBe('notify:Date of birth changed');
});
