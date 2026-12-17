/**
 * Board audit round 1, A5 (17 Dec 2026) · N-j for the ORGANISER's card ("Payments to check"). The organiser check
 * (isTournamentOrganiser) read a failed tournaments / co-organisers read as "not an organiser" → 403 → the app hides the
 * card: a real organiser saw nothing, no error, no Retry. Now:
 *  - the organiser read fails → 503 FEE_READ_FAILED (the card says so, with a Retry), not 403;
 *  - the claims read fails → `unavailable: true` (OWN-2: no test caught it answering a plain empty list);
 *  - every claim is listed, past 1000 (no quantity caps; the list was one unranged read);
 *  - Confirm paid / Not received: the organiser read failing is 503 (not 403), a failed save is 503 (not "ok").
 */
import { fakeDb } from './helpers/fakeSupabase';

let failOn: { table: string; op: string } | null = null;
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { feeClaims, confirmPaid, rejectPaid } from '../controllers/fees.controller';

const T = '00000000-0000-4000-8000-0000000000aa';
const ORG = 'org-1';
const seed = (claims = 2) => {
  failOn = null;
  db = fakeDb({
    tournaments: [{ id: T, name: 'Club Cup', entry_fee: 500, created_by: ORG, parent_id: null, settings: {} }],
    tournament_organisers: [],
    tournament_entries: Array.from({ length: claims }, (_, i) => ({ id: `e${String(i).padStart(5, '0')}`, tournament_id: T, team_id: `t${i}`, status: 'approved', fee_claimed_at: `2026-12-1${i % 10}T00:00:00Z`, fee_claim_ref: null, fee_paid_at: null, team: { name: `Team ${i}` } })),
    team_members: [],
  }, { maxRows: 1000, unordered: true /* round 2 (T2): pages read with no order skip or repeat rows */, fail: (t, op) => (failOn && failOn.table === t && failOn.op === op ? { message: 'boom', code: '57014' } : null) });
};
const call = async (fn: (req: any, res: any) => Promise<unknown>, user = ORG, params: Record<string, string> = {}) => {
  const out: { status: number; body: any } = { status: 200, body: null };
  const res: any = { status: (s: number) => { out.status = s; return res; }, json: (b: unknown) => { out.body = b; return res; } };
  await fn({ userId: user, params: { id: T, ...params }, body: {} } as any, res);
  return out;
};

test('control: the organiser sees the claims; a stranger is refused (403)', async () => {
  seed();
  const ok = await call(feeClaims);
  expect(ok.status).toBe(200);
  expect(ok.body.claims).toHaveLength(2);
  expect(ok.body.unavailable).toBeUndefined();
  expect((await call(feeClaims, 'stranger')).status).toBe(403);
});

test('the organiser read fails (tournaments) → 503 FEE_READ_FAILED, not 403', async () => {
  seed();
  failOn = { table: 'tournaments', op: 'select' };
  const out = await call(feeClaims);
  expect([out.status, out.body.code]).toEqual([503, 'FEE_READ_FAILED']);
});

test('the co-organiser read fails → 503 FEE_READ_FAILED, not 403', async () => {
  seed();
  failOn = { table: 'tournament_organisers', op: 'select' };
  const out = await call(feeClaims, 'co-org');
  expect([out.status, out.body.code]).toEqual([503, 'FEE_READ_FAILED']);
});

test('OWN-2: the claims read fails → unavailable (never a plain empty list)', async () => {
  seed();
  failOn = { table: 'tournament_entries', op: 'select' };
  const out = await call(feeClaims);
  expect(out.status).toBe(200);
  expect(out.body).toEqual({ claims: [], unavailable: true });
});

test('every claim past 1000 (2,345 teams say they paid)', async () => {
  seed(2345);
  const out = await call(feeClaims);
  expect(out.body.claims).toHaveLength(2345);
  expect(new Set(out.body.claims.map((c: any) => c.entry_id)).size).toBe(2345);
});

test('Confirm paid / Not received: a failed organiser read is 503; a failed save is 503, not ok', async () => {
  seed();
  failOn = { table: 'tournaments', op: 'select' };
  expect((await call(confirmPaid, ORG, { entryId: 'e00000' })).status).toBe(503);
  expect((await call(rejectPaid, ORG, { entryId: 'e00000' })).status).toBe(503);
  failOn = { table: 'tournament_entries', op: 'update' };
  const c = await call(confirmPaid, ORG, { entryId: 'e00000' });
  expect([c.status, c.body.code]).toEqual([503, 'FEE_SAVE_FAILED']);
  const r = await call(rejectPaid, ORG, { entryId: 'e00000' });
  expect([r.status, r.body.code]).toEqual([503, 'FEE_SAVE_FAILED']);
  failOn = null;
  expect((await call(confirmPaid, ORG, { entryId: 'e00000' })).body).toEqual({ ok: true });
});
