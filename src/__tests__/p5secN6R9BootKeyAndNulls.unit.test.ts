/**
 * Phase 5 security, re-audit round 9 N6 (hardening):
 *  1. DOB_PRINT_KEY was checked per call, not at boot: unset in production the server started and every age-limited
 *     check with a private player answered 500 / 503 — silent until used. Now it is checked when the server STARTS (as
 *     the JWT secrets are): production without a 16+ character key refuses to start.
 *  2. The cool-down read sorted `decided_at DESC`, which Postgres answers NULLS FIRST: an approved row with no decision
 *     time (hand-edited — no path writes one) came back first and read as "no approval" → no window. Now the latest
 *     DATED approval is read (nulls last) and an undated approved row counts from when it was asked for — a missing
 *     date never opens the 30-day window. (The fake sorts nulls as Postgres does here: `pgNulls`.)
 */
import * as ts from 'typescript';
import { readFileSync } from 'fs';
import { join } from 'path';
import { fakeDb } from './helpers/fakeSupabase';

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { checkDobPrintKeyAtBoot } from '../utils/privateAttrs';
// eslint-disable-next-line import/first
import { getMyDobRequest, adminDecideDobRequest, adminListDobRequests } from '../controllers/dobChange.controller';

const call = async (fn: any, userId: string, body: Record<string, unknown> = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, headers: {}, body, params, query } as any, r); return r;
};
afterEach(() => jest.useRealTimers());

test('1: production without a 16+ character DOB_PRINT_KEY refuses to start; with one, or outside production, it starts', () => {
  expect(() => checkDobPrintKeyAtBoot({ NODE_ENV: 'production' })).toThrow(/DOB_PRINT_KEY must be set/);
  expect(() => checkDobPrintKeyAtBoot({ NODE_ENV: 'production', DOB_PRINT_KEY: 'short-key-15chr' })).toThrow(/DOB_PRINT_KEY/);
  expect(() => checkDobPrintKeyAtBoot({ NODE_ENV: 'production', DOB_PRINT_KEY: 'a-real-key-of-16+' })).not.toThrow();
  expect(() => checkDobPrintKeyAtBoot({ NODE_ENV: 'development' })).not.toThrow();
  expect(() => checkDobPrintKeyAtBoot({})).not.toThrow();
});

test('1: index.ts runs the check at the top level, before the server listens', () => {
  const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', src, ts.ScriptTarget.Latest, true);
  const top = sf.statements.filter((s) => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && s.expression.expression.getText(sf) === 'checkDobPrintKeyAtBoot');
  expect(top).toHaveLength(1);
  const listenAt = src.indexOf('app.listen(');
  expect(listenAt).toBeGreaterThan(0);
  expect(top[0]!.getStart(sf)).toBeLessThan(listenAt);
});

const seed = (rows: Array<Record<string, unknown>>) => {
  db = fakeDb({
    users: [{ id: P, name: 'P', username: 'p', dob: '1990-06-01', created_at: '2026-01-01T00:00:00Z', deleted_at: null }, { id: ADMIN, name: 'A', username: 'a', dob: '1980-01-01', created_at: '2020-01-01T00:00:00Z', deleted_at: null }],
    dob_change_requests: rows, parental_consents: [], tie_fit_asks: [], tournament_invites: [], team_members: [], match_participants: [], admin_actions: [],
  }, { pgNulls: true });
};
const R = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-0000000000${String(n).padStart(2, '0')}`;

test('2: an approved row with no decision time does not hide the real latest approval (NULLS FIRST)', async () => {
  seed([
    { id: R(1), user_id: P, current_dob: '1990-06-01', requested_dob: '1990-06-01', status: 'approved', created_at: '2026-10-01T00:00:00Z', decided_at: null }, // hand-edited
    { id: R(2), user_id: P, current_dob: '1990-06-01', requested_dob: '1990-06-01', status: 'approved', created_at: '2026-12-09T00:00:00Z', decided_at: '2026-12-10T06:00:00Z' },
    { id: R(3), user_id: P, current_dob: '1990-06-01', requested_dob: '1991-06-01', status: 'pending', created_at: '2026-12-11T00:00:00Z' },
  ]);
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'setImmediate', 'nextTick'] }).setSystemTime(new Date('2026-12-15T06:00:00Z'));
  expect((await call(getMyDobRequest, P)).body.next_change_from).toBe('2027-01-09');
  const plain = await call(adminDecideDobRequest, ADMIN, {}, { id: R(3), action: 'approve' });
  expect(`${plain.statusCode}:${plain.body.code}`).toBe('409:DOB_COOLDOWN');
  const list = await call(adminListDobRequests, ADMIN, {}, {}, { status: 'pending' });
  expect(list.body.requests[0].history.next_change_from).toBe('2027-01-09');
});

test('2: an undated approved row alone counts from when it was asked for — never "no window"', async () => {
  seed([
    { id: R(1), user_id: P, current_dob: '1990-06-01', requested_dob: '1990-06-01', status: 'approved', created_at: '2026-12-01T06:00:00Z', decided_at: null },
    { id: R(3), user_id: P, current_dob: '1990-06-01', requested_dob: '1991-06-01', status: 'pending', created_at: '2026-12-11T00:00:00Z' },
  ]);
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'setImmediate', 'nextTick'] }).setSystemTime(new Date('2026-12-15T06:00:00Z'));
  expect((await call(getMyDobRequest, P)).body.next_change_from).toBe('2026-12-31');
  expect((await call(adminDecideDobRequest, ADMIN, {}, { id: R(3), action: 'approve' })).body.code).toBe('DOB_COOLDOWN');
  const list = await call(adminListDobRequests, ADMIN, {}, {}, { status: 'pending' });
  expect(list.body.requests[0].history.next_change_from).toBe('2026-12-31');
});
