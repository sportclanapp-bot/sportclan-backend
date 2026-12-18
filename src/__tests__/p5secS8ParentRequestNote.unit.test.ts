/**
 * Phase 5 security S-8: POST /parental/request sent "<name> asked you to approve their SportClan account" to the
 * owner of any number, with no block check, and again on every repeat — any account with an under-18 date of birth
 * (an adult can type one) could use it to message a stranger, or someone who had blocked them, over and over.
 * Now: the note goes once per number, and never across a block. Same fake database as pd5ParentApproval.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { indiaToday } from '../utils/parentalConsent';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/reauth', () => ({ reauthRefusal: async () => null }));
const pushed: Array<{ userId: string; type: string }> = [];
jest.mock('../utils/expoPush', () => ({ sendExpoPush: jest.fn(async () => undefined), sendPush: jest.fn(async () => undefined), checkPushReceipts: jest.fn() }));
jest.mock('../utils/notify', () => {
  const real = jest.requireActual('../utils/notify');
  const notifyUser = jest.fn(async (a: { userId: string; type: string }) => { pushed.push(a); });
  return {
    ...real,
    notifyUser,
    // the real rule (blockedUserIds of the one told), delivering through the stand-in above
    notifyUnlessBlocked: async (actor: string, a: { userId: string; type: string }) => {
      const { blockedUserIds } = jest.requireActual('../utils/blocks');
      if (actor !== a.userId && (await blockedUserIds(a.userId)).has(actor)) return;
      await notifyUser(a);
    },
  };
});
// eslint-disable-next-line import/first
import { requestParentApproval } from '../controllers/parentalConsent.controller';

const CHILD = '11111111-1111-4111-8111-000000000001';
const PARENT = '11111111-1111-4111-8111-000000000002';
const t = indiaToday();
const fourteen = `${Number(t.slice(0, 4)) - 14}${t.slice(4)}`;
const seed = (blocks: Array<Record<string, unknown>> = []) => fakeDb({
  users: [
    { id: CHILD, name: 'Kiran', username: 'kiran', phone: '+919811111111', dob: fourteen, deleted_at: null },
    { id: PARENT, name: 'Meera', username: 'meera', phone: '+919822222222', dob: '1980-01-01', deleted_at: null },
  ],
  parental_consents: [],
  parental_consent_events: [],
  user_blocks: blocks,
});
const ask = async () => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await requestParentApproval({ userId: CHILD, body: { parent_phone: '9822222222' }, params: {}, headers: {} } as any, r);
  return r;
};
beforeEach(() => { pushed.length = 0; });

test('asking the same number again does not send the note again', async () => {
  db = seed();
  expect((await ask()).statusCode).toBe(200);
  expect((await ask()).statusCode).toBe(200);
  expect((await ask()).statusCode).toBe(200);
  expect(pushed.map((p) => p.userId)).toEqual([PARENT]);
});

test('the owner of the number who blocked the asker gets no note (the request is still saved)', async () => {
  db = seed([{ id: '11111111-1111-4111-8111-0000000000b1', blocker_id: PARENT, blocked_id: CHILD }]);
  expect((await ask()).statusCode).toBe(200);
  expect(pushed).toEqual([]);
  expect(db.t('parental_consents')).toHaveLength(1);
});
