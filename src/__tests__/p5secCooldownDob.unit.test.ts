/**
 * AD-DOB-COOLDOWN (Dipak, 15 Dec 2026 — confirmed): at most ONE approved date-of-birth change per 30 days per person.
 *  - GET /users/me/dob-request says when the next change can be asked for (next_change_from, India's date).
 *  - A request inside the window reaches the admins marked "needs an override" (round 9 N2, AD-DOB-N2 — it was refused
 *    with 409 DOB_COOLDOWN, so the override could never be used); the person is told, in plain words, with the date.
 *  - An admin may approve one inside the window only with override + a reason (10+ characters): the reason is kept on
 *    the request, written to the admin log, and counted in the row's history (overrides).
 *  - Edges for the round-9 check: India's calendar (not UTC), a withdrawn or declined request starts no window, a
 *    withdrawal doesn't reset one, nobody else is told anyone's dates.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const O = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { getMyDobRequest, requestDobChange, cancelMyDobRequest, adminDecideDobRequest, adminListDobRequests } from '../controllers/dobChange.controller';

const call = async (fn: any, userId: string, body: Record<string, unknown> = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, headers: {}, body, params, query } as any, r); return r;
};
const at = (iso: string) => jest.useFakeTimers({ doNotFake: ['setTimeout', 'setImmediate', 'nextTick'] }).setSystemTime(new Date(iso));
const mk = (extra: Array<Record<string, unknown>> = []) => {
  db = fakeDb({
    users: [
      { id: P, name: 'P', username: 'p', dob: '1990-06-01', created_at: '2026-01-01T00:00:00Z', deleted_at: null },
      { id: O, name: 'O', username: 'o', dob: '1985-01-01', created_at: '2026-01-01T00:00:00Z', deleted_at: null },
    ],
    dob_change_requests: extra, parental_consents: [], tie_fit_asks: [], tournament_invites: [], team_members: [], match_participants: [], admin_actions: [],
  });
};
const ask = async (dob: string) => call(requestDobChange, P, { dob });
const approve = async (id: string, body: Record<string, unknown> = {}) => call(adminDecideDobRequest, ADMIN, body, { id, action: 'approve' });
const dob = () => (db.t('users') as any[]).find((u) => u.id === P).dob;
afterEach(() => jest.useRealTimers());

test('one approved change, then 30 India days: the date is said, a request inside waits for an admin\'s override (said in plain words), on the day it goes', async () => {
  mk();
  at('2026-12-14T20:00:00Z'); // 15 Dec 2026, 01:30 in India
  const r1 = await ask('1990-06-02');
  expect((await approve(r1.body.pending.id)).body).toEqual({ ok: true, status: 'approved' });
  expect(dob()).toBe('1990-06-02');
  expect((await call(getMyDobRequest, P)).body.next_change_from).toBe('2027-01-14');
  at('2027-01-13T18:29:00Z'); // 13 Jan, 23:59 in India — still inside
  const no = await ask('1990-06-03');
  // round 9 N2 (changed expectation): it reaches the admins, marked — it was 409 DOB_COOLDOWN with these words
  expect(`${no.statusCode}:${no.body.pending.needs_override}:${no.body.next_change_from}`).toBe('200:true:2027-01-14');
  expect(no.body.pending.message).toBe('Waiting for an admin: your last change was on 15 Dec 2026. A date of birth changes once every 30 days, so before 14 Jan 2027 an admin has to approve it early.');
  expect((db.t('dob_change_requests') as any[]).filter((r) => r.status === 'pending')).toHaveLength(1);
  at('2027-01-13T18:31:00Z'); // 14 Jan, 00:01 in India
  const g = (await call(getMyDobRequest, P)).body;
  expect([g.next_change_from, g.pending.needs_override]).toEqual([null, false]); // the wait is over: an ordinary request
  const yes = await ask('1990-06-03');
  expect(yes.statusCode).toBe(200);
});

test('the admin can\'t approve inside the window without override + a reason; with them it goes, kept and logged', async () => {
  // an approval on 10 Dec, and a request already waiting (made before this rule)
  mk([
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000a1', user_id: P, current_dob: '1990-06-01', requested_dob: '1990-06-01', status: 'approved', created_at: '2026-12-09T00:00:00Z', decided_at: '2026-12-10T06:00:00Z' },
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000a2', user_id: P, current_dob: '1990-06-01', requested_dob: '1991-06-01', status: 'pending', created_at: '2026-12-11T00:00:00Z' },
  ]);
  at('2026-12-15T06:00:00Z');
  const R2 = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000a2';
  const plain = await approve(R2);
  expect(`${plain.statusCode}:${plain.body.code}:${plain.body.next_change_from}`).toBe('409:DOB_COOLDOWN:2027-01-09');
  expect(plain.body.error).toMatch(/changed on 10 Dec 2026\. The next change can be approved from 9 Jan 2027/);
  const short = await approve(R2, { override: true, reason: 'typo' });
  expect(short.body.code).toBe('DOB_COOLDOWN');
  const noFlag = await approve(R2, { reason: 'Birth certificate shown on call' });
  expect(noFlag.body.code).toBe('DOB_COOLDOWN');
  expect(dob()).toBe('1990-06-01');
  expect((db.t('dob_change_requests') as any[]).find((r) => r.id === R2).status).toBe('pending');
  // the admin row says it before anyone presses approve
  const list = await call(adminListDobRequests, ADMIN, {}, {}, { status: 'pending' });
  expect(list.body.requests[0].history).toMatchObject({ approved: 1, overrides: 0, next_change_from: '2027-01-09' });
  const ok = await approve(R2, { override: true, reason: 'Birth certificate shown on call' });
  expect(ok.body).toEqual({ ok: true, status: 'approved' });
  expect(dob()).toBe('1991-06-01');
  expect((db.t('dob_change_requests') as any[]).find((r) => r.id === R2).override_reason).toBe('Birth certificate shown on call');
  expect((db.t('admin_actions') as any[]).map((a) => `${a.action}:${a.target_id === P}:${/Birth certificate/.test(a.summary)}`)).toEqual(['dob_cooldown_override:true:true']);
  const hist = await call(adminListDobRequests, ADMIN, {}, {}, { status: 'approved' });
  expect(hist.body.requests.find((r: any) => r.id === R2).history).toMatchObject({ approved: 1, overrides: 0 });
  expect(hist.body.requests.find((r: any) => r.id !== R2).history).toMatchObject({ approved: 1, overrides: 1 });
});

test('a declined or withdrawn request starts no window; withdrawing inside a window doesn\'t reset it', async () => {
  mk();
  at('2026-12-15T06:00:00Z');
  const a = await ask('1990-06-02');
  expect((await call(adminDecideDobRequest, ADMIN, {}, { id: a.body.pending.id, action: 'decline' })).body.status).toBe('declined');
  const b = await ask('1990-06-03');
  expect(b.statusCode).toBe(200);
  expect((await call(cancelMyDobRequest, P)).statusCode).toBe(200);
  expect((await call(getMyDobRequest, P)).body.next_change_from).toBeNull();
  const c = await ask('1990-06-04');
  expect((await approve(c.body.pending.id)).body.status).toBe('approved');
  at('2026-12-20T06:00:00Z');
  expect((await ask('1990-06-05')).body.pending.needs_override).toBe(true); // round 9 N2: waits for an override
  await call(cancelMyDobRequest, P);
  expect((await ask('1990-06-05')).body.pending.needs_override).toBe(true); // withdrawing reset nothing
});

test('nobody else reads it: another person\'s GET carries no date of theirs; a failed read refuses (never "no window")', async () => {
  mk([{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000a1', user_id: P, current_dob: '1990-06-01', requested_dob: '1990-06-01', status: 'approved', created_at: '2026-12-09T00:00:00Z', decided_at: '2026-12-10T06:00:00Z' }]);
  at('2026-12-15T06:00:00Z');
  expect((await call(getMyDobRequest, O)).body.next_change_from).toBeNull();
  expect((await call(getMyDobRequest, P)).body.next_change_from).toBe('2027-01-09');
  const from = db.client.from.bind(db.client);
  (db.client as any).from = (t: string) => { const b = from(t); if (t === 'dob_change_requests') { const sel = b.select; b.select = (...x: unknown[]) => { const q = sel(...x); if (String(x[0]).includes('decided_at') && !String(x[0]).includes('override')) q.then = (res: any) => Promise.resolve(res({ data: null, error: { message: 'boom' } })); return q; }; } return b; };
  const r = await ask('1990-06-07');
  expect(r.statusCode).toBe(500);
  expect((db.t('dob_change_requests') as any[]).filter((x) => x.status === 'pending')).toEqual([]);
});
