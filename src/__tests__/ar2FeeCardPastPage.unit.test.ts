/**
 * Team-group audit round 2 (N-a, 16 Dec 2026) · the aa6cdec8 fee-card fix, past its first test (450 teams):
 *   (i)  a captain of 1,200 teams whose entered team is the 1,138th row: the managed teams are read past the 1,000-row
 *        page (one read stops at 1,000 and the card would miss it — the auditor's AR2-F1);
 *   (ii) the entries read fails: the card says "unavailable", never an empty list that reads as "nothing to pay"
 *        (AR2-F3: the error dropped).
 */
const TEAMS = Array.from({ length: 1200 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
const MINE = TEAMS[1137]!;
let mockFailEntries = false;
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    let ins: string[] | null = null; let range: [number, number] = [0, 999];
    const chain: any = {};
    for (const m of ['select', 'eq', 'order']) chain[m] = jest.fn(() => chain);
    chain.in = jest.fn((col: string, v: string[]) => { if (col === 'team_id') ins = v; return chain; });
    chain.range = jest.fn((a: number, b: number) => { range = [a, b]; return chain; });
    chain.maybeSingle = jest.fn(async () => ({ data: { id: 't1', name: 'T', entry_fee: 3000, settings: {} }, error: null }));
    chain.then = (ok: (v: unknown) => unknown) => {
      // a read returns at most 1,000 rows (PostgREST's page), from its range
      if (t === 'team_members') return Promise.resolve(ok({ data: TEAMS.slice(range[0], Math.min(range[1], range[0] + 999) + 1).map((team_id) => ({ team_id })), error: null }));
      if (t === 'tournament_entries' && mockFailEntries) return Promise.resolve(ok({ data: null, error: { message: 'boom', code: '57014' } }));
      const data = (ins ?? []).filter((id) => id === MINE).map((team_id) => ({ id: 'e1', team_id, status: 'approved', fee_paid_at: null, fee_claimed_at: null, fee_claim_ref: null, team: { name: 'Mine' } }));
      return Promise.resolve(ok({ data, error: null }));
    };
    return chain;
  };
  return { supabase: { from: jest.fn(start) } };
});
// eslint-disable-next-line import/first
import { myFee } from '../controllers/fees.controller';

const call = async () => {
  let out: any = null;
  const res: any = { status: () => res, json: (b: unknown) => { out = b; return res; } };
  await myFee({ userId: 'u1', params: { id: '00000000-0000-4000-8000-0000000000aa' } } as any, res);
  return out;
};

test('(i) a captain of 1,200 teams: the entered team past the first 1,000 rows gets its fee card', async () => {
  mockFailEntries = false;
  const out = await call();
  expect(out.unavailable).toBeUndefined();
  expect(out.entries.map((e: any) => [e.team_id, e.team_name, e.status, e.paid])).toEqual([[MINE, 'Mine', 'approved', false]]);
  expect(out.fee).toBe(3000);
});

test('(ii) the entries read fails: "unavailable", not an empty list', async () => {
  mockFailEntries = true;
  const out = await call();
  expect(out).toEqual({ entries: [], fee: 3000, upi: null, unavailable: true });
});
