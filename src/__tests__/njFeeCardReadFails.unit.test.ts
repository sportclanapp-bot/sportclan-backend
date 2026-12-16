/**
 * N-j (Dipak, 16 Dec 2026: fix before launch, board-group batch) · the fee card never hides a failed read.
 * `managerTeams` swallowed its read error (`.catch(() => null)` → no teams), so a captain whose team read failed got an
 * empty card (the app hid it) and "I've paid" answered NOT_CAPTAIN. Now:
 *   (i)   the managed-teams read fails → GET /my-fee says `unavailable: true` (as the entries read already did);
 *   (ii)  the tournament read fails → 503 FEE_READ_FAILED, not 404 "Tournament not found";
 *   (iii) "I've paid" when the managed-teams read fails → 503 FEE_READ_FAILED, not 403 NOT_CAPTAIN;
 *   (iv)  control: a user who manages no team (the read worked) still gets the plain empty answer, no `unavailable`.
 */
let mockFail: { teams?: boolean; tournament?: boolean } = {};
let mockTeams: string[] = [];
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    const chain: any = {};
    for (const m of ['select', 'eq', 'in', 'order', 'range', 'update', 'not', 'is']) chain[m] = jest.fn(() => chain);
    chain.maybeSingle = jest.fn(async () => {
      if (t === 'tournaments') return mockFail.tournament ? { data: null, error: { message: 'boom', code: '57014' } } : { data: { id: 't1', name: 'T', entry_fee: 3000, settings: {} }, error: null };
      if (t === 'tournament_entries') return { data: { id: 'e1', team_id: 'team-1', status: 'approved', fee_paid_at: null, fee_claimed_at: null, fee_claim_ref: null, team: { name: 'Mine' } }, error: null };
      return { data: null, error: null };
    });
    chain.then = (ok: (v: unknown) => unknown) => {
      if (t === 'team_members') return Promise.resolve(ok(mockFail.teams ? { data: null, error: { message: 'boom', code: '57014' } } : { data: mockTeams.map((team_id) => ({ team_id })), error: null }));
      if (t === 'tournament_entries') return Promise.resolve(ok({ data: mockTeams.includes('team-1') ? [{ id: 'e1', team_id: 'team-1', status: 'approved', fee_paid_at: null, fee_claimed_at: null, fee_claim_ref: null, team: { name: 'Mine' } }] : [], error: null }));
      return Promise.resolve(ok({ data: [], error: null }));
    };
    return chain;
  };
  return { supabase: { from: jest.fn(start) } };
});
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentAuth', () => ({ isTournamentOrganiser: jest.fn(async () => false), tournamentOrganiserIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { myFee, claimPaid } from '../controllers/fees.controller';

const TID = '00000000-0000-4000-8000-0000000000aa';
const call = async (fn: typeof myFee, req: Record<string, unknown>) => {
  const out: { status: number; body: any } = { status: 200, body: null };
  const res: any = { status: (s: number) => { out.status = s; return res; }, json: (b: unknown) => { out.body = b; return res; } };
  await fn({ userId: 'u1', params: { id: TID, entryId: 'e1' }, body: {}, ...req } as any, res);
  return out;
};

beforeEach(() => { mockFail = {}; mockTeams = ['team-1']; });

test('baseline: a captain whose reads work gets the card', async () => {
  const out = await call(myFee, {});
  expect(out.status).toBe(200);
  expect(out.body.unavailable).toBeUndefined();
  expect(out.body.entries.map((e: any) => e.team_id)).toEqual(['team-1']);
});

test('(i) the managed-teams read fails: "unavailable", never an empty card', async () => {
  mockFail = { teams: true };
  const out = await call(myFee, {});
  expect(out.status).toBe(200);
  expect(out.body).toEqual({ entries: [], fee: 3000, upi: null, unavailable: true });
});

test('(ii) the tournament read fails: 503 FEE_READ_FAILED, not "Tournament not found"', async () => {
  mockFail = { tournament: true };
  const out = await call(myFee, {});
  expect(out.status).toBe(503);
  expect(out.body.code).toBe('FEE_READ_FAILED');
});

test('(iii) "I\'ve paid" while the managed-teams read fails: 503 FEE_READ_FAILED, not NOT_CAPTAIN', async () => {
  mockFail = { teams: true };
  const out = await call(claimPaid as typeof myFee, {});
  expect(out.status).toBe(503);
  expect(out.body.code).toBe('FEE_READ_FAILED');
});

test('(iv) control: a user who manages no team (the read worked) gets the plain empty answer', async () => {
  mockTeams = [];
  const out = await call(myFee, {});
  expect(out.status).toBe(200);
  expect(out.body.unavailable).toBeUndefined();
  expect(out.body.entries).toEqual([]);
  const paid = await call(claimPaid as typeof myFee, {});
  expect(paid.status).toBe(403);
  expect(paid.body.code).toBe('NOT_CAPTAIN');
});
