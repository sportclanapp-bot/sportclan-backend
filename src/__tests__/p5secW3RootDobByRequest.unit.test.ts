/**
 * Phase 5 security, SEC-W-3 root fix (Dipak's decision, 14 Dec 2026). Six audit rounds closed "pairs N+ combined"
 * leaks one variant at a time — each a check re-run on a birth date someone moved between a setting and a re-check.
 * The root fix: a person changes their own date of birth freely only in their first 7 days (a typo fix); after that
 * it's a REQUEST an admin approves (Edit profile keeps the control, relabelled "Request change"). A first date on a
 * profile that has none isn't a change. The admin's answer is a compare-and-set (decided once), the approval a
 * compare-and-set on the date the request was made against, and the person hears the outcome either way.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { updateMe } from '../controllers/users.controller';
// eslint-disable-next-line import/first
import { getMyDobRequest, requestDobChange, cancelMyDobRequest, adminDecideDobRequest, adminListDobRequests } from '../controllers/dobChange.controller';
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';
// eslint-disable-next-line import/first
import adminRouter from '../routes/admin.routes';
// eslint-disable-next-line import/first
import { requireAdmin } from '../middleware/admin.middleware';
// eslint-disable-next-line import/first
import { dobEditRefusal, dobChangeIsFree } from '../utils/dobChange';

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
const DAY = 86_400_000;
const joined = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();
const call = async (fn: any, userId: string, body: Record<string, unknown> = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, headers: {}, body, params, query } as any, r);
  return r;
};
const mk = (dob: string | null, daysAgo: number) => {
  db = fakeDb({ users: [{ id: 'me', name: 'Me', username: 'me', dob, show_dob: false, created_at: joined(daysAgo), deleted_at: null }], dob_change_requests: [] });
  (notifyUsers as jest.Mock).mockClear();
};
const dobNow = () => (db.tables.users as any[]).find((u) => u.id === 'me')!.dob;
const reqs = () => db.t('dob_change_requests') as any[];

test('the first 7 days: Edit profile changes the date of birth freely (a typo fix)', async () => {
  mk('1990-01-01', 6);
  const r = await call(updateMe, 'me', { dob: '1991-02-02' });
  expect(r.statusCode).toBe(200);
  expect(dobNow()).toBe('1991-02-02');
});

test('after 7 days a profile save can’t change it — nor clear it — only a request can', async () => {
  for (const next of ['1991-02-02', '']) {
    mk('1990-01-01', 8);
    const r = await call(updateMe, 'me', { dob: next });
    expect(r.statusCode).toBe(409);
    expect(r.body.code).toBe('DOB_CHANGE_BY_REQUEST');
    expect(dobNow()).toBe('1990-01-01');
  }
});

test('after 7 days: the same date sent again (the whole form saved) is no change; a first date on an empty profile stays free', async () => {
  mk('1990-01-01', 30);
  expect((await call(updateMe, 'me', { dob: '1990-01-01', name: 'Me' })).statusCode).toBe(200);
  mk(null, 30);
  expect((await call(updateMe, 'me', { dob: '1985-05-05' })).statusCode).toBe(200);
  expect(dobNow()).toBe('1985-05-05');
});

test('an unknown sign-up time counts as past the 7 days (fails closed)', () => {
  expect(dobChangeIsFree({ dob: '1990-01-01', created_at: null })).toBe(false);
  expect(dobEditRefusal({ dob: '1990-01-01', created_at: undefined }, '1991-01-01')?.code).toBe('DOB_CHANGE_BY_REQUEST');
});

test('a request: one waiting a person (a new one replaces it), shown back; refused while the person can still edit freely', async () => {
  mk('1990-01-01', 6);
  expect((await call(requestDobChange, 'me', { dob: '1991-01-01' })).body.code).toBe('DOB_EDIT_FREE');
  mk('1990-01-01', 10);
  expect((await call(requestDobChange, 'me', { dob: '1990-01-01' })).body.code).toBe('DOB_SAME');
  expect((await call(requestDobChange, 'me', { dob: 'soon' })).body.code).toBe('INVALID_DOB');
  const a = await call(requestDobChange, 'me', { dob: '1991-01-01' });
  expect(a.statusCode).toBe(200);
  const b = await call(requestDobChange, 'me', { dob: '1992-02-02' });
  expect(b.body.pending.requested_dob).toBe('1992-02-02');
  expect(reqs().map((x) => `${x.requested_dob}:${x.status}`)).toEqual(['1991-01-01:cancelled', '1992-02-02:pending']);
  const g = await call(getMyDobRequest, 'me');
  expect(g.body).toMatchObject({ editable: false, pending: { requested_dob: '1992-02-02' } });
  expect(dobNow()).toBe('1990-01-01'); // nothing changes until an admin approves
  await call(cancelMyDobRequest, 'me');
  expect((await call(getMyDobRequest, 'me')).body.pending).toBeNull();
});

test('an admin approves: the date is written, the person is told; a second answer is refused (approving again only re-checks)', async () => {
  mk('1990-01-01', 10);
  const id = (await call(requestDobChange, 'me', { dob: '1991-01-01' })).body.pending.id;
  const list = await call(adminListDobRequests, ADMIN, {}, {}, { status: 'pending' });
  expect(list.body.requests.map((x: any) => [x.current_dob, x.requested_dob, x.user?.name])).toEqual([['1990-01-01', '1991-01-01', 'Me']]);
  const ok = await call(adminDecideDobRequest, ADMIN, {}, { id, action: 'approve' });
  expect(ok.body).toEqual({ ok: true, status: 'approved' });
  expect(dobNow()).toBe('1991-01-01');
  expect(reqs()[0]).toMatchObject({ status: 'approved', decided_by: ADMIN });
  expect((notifyUsers as jest.Mock).mock.calls.map((c) => [c[0], c[1].title])).toEqual([[['me'], 'Date of birth changed']]);
  const again = await call(adminDecideDobRequest, ADMIN, {}, { id, action: 'decline' });
  expect(again.body.code).toBe('DOB_REQUEST_CLOSED');
  const re = await call(adminDecideDobRequest, ADMIN, {}, { id, action: 'approve' });
  expect(re.body).toEqual({ ok: true, status: 'approved', rechecked: true });
  expect((notifyUsers as jest.Mock).mock.calls).toHaveLength(1); // told once
});

test('an admin declines: nothing changes, the person is told (with the admin’s note)', async () => {
  mk('1990-01-01', 10);
  const id = (await call(requestDobChange, 'me', { dob: '1991-01-01' })).body.pending.id;
  const r = await call(adminDecideDobRequest, ADMIN, { note: 'Send an ID first.' }, { id, action: 'decline' });
  expect(r.body.status).toBe('declined');
  expect(dobNow()).toBe('1990-01-01');
  expect((notifyUsers as jest.Mock).mock.calls[0][1].body).toMatch(/Send an ID first\./);
});

test('an approval of a request whose date moved since (another approval) is withdrawn, never written', async () => {
  mk('1990-01-01', 10);
  const id = (await call(requestDobChange, 'me', { dob: '1991-01-01' })).body.pending.id;
  (db.tables.users as any[])[0].dob = '1989-09-09';
  const r = await call(adminDecideDobRequest, ADMIN, {}, { id, action: 'approve' });
  expect(r.body.code).toBe('DOB_CHANGED');
  expect(dobNow()).toBe('1989-09-09');
  expect(reqs()[0].status).toBe('cancelled');
});

test('the admin routes sit behind the admin gate', () => {
  const stack = (adminRouter as any).stack as Array<{ handle: unknown; route?: { path: string } }>;
  const gate = stack.findIndex((l) => l.handle === requireAdmin);
  const list = stack.findIndex((l) => l.route?.path === '/dob-requests');
  const decide = stack.findIndex((l) => l.route?.path === '/dob-requests/:id/:action');
  expect(gate).toBeGreaterThanOrEqual(0);
  expect(list).toBeGreaterThan(gate);
  expect(decide).toBeGreaterThan(gate);
});
