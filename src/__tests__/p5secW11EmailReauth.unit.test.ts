/**
 * Phase 5 security SEC-W-11 (S-25; Dipak 12 Dec 2026): the sign-in email changed with an access token alone. A new or
 * cleared address now asks "Confirm it's you" first — the same check as Change phone (current password, or a code to
 * the current number). The address the account already has, sent again by Edit profile, asks nothing.
 */
import bcrypt from 'bcryptjs';
import { fakeDb } from './helpers/fakeSupabase';

const ctr = new Map<string, number>();
jest.mock('../utils/otpStore', () => ({
  bumpCounter: jest.fn(async (k: string) => { const n = (ctr.get(k) ?? 0) + 1; ctr.set(k, n); return n; }),
  readCounter: jest.fn(async (k: string) => ctr.get(k) ?? 0), clearCounter: jest.fn(async () => undefined), setOtp: jest.fn(), getOtp: jest.fn(), deleteOtp: jest.fn(),
}));
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { updateMe } from '../controllers/users.controller';

const HASH = bcrypt.hashSync('right-pass', 4);
const call = async (body: Record<string, unknown>) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await updateMe({ userId: 'me', headers: {}, body } as any, r);
  return r;
};
const emailNow = () => (db.tables.users as Array<{ id: string; email: string | null }>).find((u) => u.id === 'me')!.email;

beforeEach(() => {
  ctr.clear();
  db = fakeDb({ users: [{ id: 'me', email: 'me@x.com', phone: '+919800000001', password_hash: HASH, deleted_at: null }] });
});

test('a new address with a token alone is refused: Confirm it’s you', async () => {
  const r = await call({ email: 'thief@x.com' });
  expect(r.statusCode).toBe(403);
  expect(r.body.code).toBe('REAUTH_REQUIRED');
  expect(r.body.methods).toEqual(['password', 'code']);
  expect(emailNow()).toBe('me@x.com');
});

test('clearing the address needs the check too', async () => {
  const r = await call({ email: '' });
  expect(r.body?.code).toBe('REAUTH_REQUIRED');
  expect(emailNow()).toBe('me@x.com');
});

test('a wrong password is refused; the right one changes it', async () => {
  expect((await call({ email: 'new@x.com', current_password: 'nope' })).body.code).toBe('REAUTH_WRONG');
  const ok = await call({ email: 'new@x.com', current_password: 'right-pass' });
  expect(ok.statusCode).toBe(200);
  expect(emailNow()).toBe('new@x.com');
});

test('the same address sent again (Edit profile saves the whole form) asks nothing', async () => {
  const r = await call({ email: 'ME@x.com', name: 'Me' });
  expect(r.statusCode).toBe(200);
});
