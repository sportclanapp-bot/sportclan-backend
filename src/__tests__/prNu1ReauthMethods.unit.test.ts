/**
 * PR-NU-1 (Phase 3 personas, 4 Dec 2026): /users/me names the account's own Confirm-it's-you methods (reauth_methods),
 * the same rule the refusal uses, so the app asks for the password / code BEFORE the first Delete account / Change
 * phone instead of after a refusal (the person confirmed twice).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));

// eslint-disable-next-line import/first
import { reauthMethods } from '../utils/reauth';

describe('PR-NU-1: reauthMethods', () => {
  it('a password and a real number → both', async () => {
    db = fakeDb({ users: [{ id: 'a', phone: '+919000000050', password_hash: 'x' }] });
    expect(await reauthMethods('a')).toEqual(['password', 'code']);
  });
  it('an email sign-up (placeholder +0… number) with a password → the password only', async () => {
    db = fakeDb({ users: [{ id: 'b', phone: '+0123456789', password_hash: 'x' }] });
    expect(await reauthMethods('b')).toEqual(['password']);
  });
  it('a phone sign-up with no password → the code only', async () => {
    db = fakeDb({ users: [{ id: 'c', phone: '+919000000051', password_hash: null }] });
    expect(await reauthMethods('c')).toEqual(['code']);
  });
  it('nothing to check with → none (the server lets the action through)', async () => {
    db = fakeDb({ users: [{ id: 'd', phone: null, password_hash: null }] });
    expect(await reauthMethods('d')).toEqual([]);
  });
  it('/users/me sends them (getMe reads reauthMethods and sets reauth_methods)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../controllers/users.controller.ts'), 'utf8');
    const me = src.slice(src.indexOf('export async function getMe'), src.indexOf('export async function', src.indexOf('export async function getMe') + 10));
    expect(me).toMatch(/safe\(reauthMethods\(userId\)/);
    expect(me).toMatch(/\.reauth_methods = reauth_methods/);
  });
});
