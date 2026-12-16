/**
 * Team group audit (15 Dec 2026) · "no quantity caps": a captain of hundreds of teams still gets the fee card.
 * myFee read the user's managed teams in one `.in('team_id', [...])` (410 ids overflow one request URL → the read failed
 * and the card silently vanished); now the teams are read past 1,000 rows and the entries in chunks.
 */
const TEAMS = Array.from({ length: 450 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
const MINE = TEAMS[437]!;
const inLens: number[] = [];
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    let ins: string[] | null = null; let range: [number, number] = [0, 999];
    const chain: any = {};
    for (const m of ['select', 'eq', 'order', 'maybeSingle']) chain[m] = jest.fn(() => chain);
    chain.in = jest.fn((col: string, v: string[]) => { if (col === 'team_id') { ins = v; inLens.push(v.length); } return chain; });
    chain.range = jest.fn((a: number, b: number) => { range = [a, b]; return chain; });
    chain.maybeSingle = jest.fn(async () => ({ data: { id: 't1', name: 'T', entry_fee: 3000, settings: {} }, error: null }));
    chain.then = (ok: (v: unknown) => unknown) => {
      let data: unknown[] = [];
      if (t === 'team_members') data = TEAMS.slice(range[0], range[1] + 1).map((team_id) => ({ team_id }));
      else if (t === 'tournament_entries') data = (ins ?? []).filter((id) => id === MINE).map((team_id) => ({ id: 'e1', team_id, status: 'approved', fee_paid_at: null, fee_claimed_at: null, fee_claim_ref: null, team: { name: 'Mine' } }));
      return Promise.resolve(ok({ data, error: null }));
    };
    return chain;
  };
  return { supabase: { from: jest.fn(start) } };
});
// eslint-disable-next-line import/first
import { myFee } from '../controllers/fees.controller';
// eslint-disable-next-line import/first
import { IN_CHUNK } from '../utils/selectAll';

test('a captain of 450 teams: the fee card reads the team that is entered, in chunks (none longer than one URL holds)', async () => {
  let out: any = null;
  const res: any = { status: () => res, json: (b: unknown) => { out = b; return res; } };
  await myFee({ userId: 'u1', params: { id: '00000000-0000-4000-8000-0000000000aa' } } as any, res);
  expect(out.unavailable).toBeUndefined();
  expect(out.entries.map((e: any) => e.team_id)).toEqual([MINE]);
  expect(Math.max(...inLens)).toBeLessThanOrEqual(IN_CHUNK);
  expect(inLens.reduce((a, b) => a + b, 0)).toBe(450);
});
