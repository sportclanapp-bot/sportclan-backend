/**
 * 17 Dec 2026 (the CH-020 cross-sport check, TT run_swiss): pasting a team whose captain already captains it entered a NEW team of
 * the same name when the captain had more than 1000 captain rows — the captain's teams were read once, unranged, and PostgREST
 * stops at 1000. The read must page (order + range) until the last row.
 */
const rows = Array.from({ length: 2387 }, (_, i) => ({ id: `tm${String(i).padStart(5, '0')}`, team_id: `t${i}`, role: 'captain',
  team: { id: `t${i}`, name: i === 2386 ? 'TT Corp A 852525' : `Old team ${i}`, sport_id: 'tt', deleted_at: null, short_name: 'TCA' } }));
const calls: Array<{ range: [number, number] | null; ordered: boolean }> = [];
function builder() {
  const st = { range: null as [number, number] | null, ordered: false };
  const res = () => { calls.push({ ...st }); const [f, t] = st.range ?? [0, 999]; return { data: rows.slice(f, Math.min(t, f + 999) + 1), error: null }; }; // never more than 1000 rows
  const b: Record<string, unknown> = {
    select: () => b, eq: () => b, in: () => b,
    order: () => { st.ordered = true; return b; },
    range: (f: number, t: number) => { st.range = [f, t]; return b; },
    then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(res()).then(ok, ko),
  };
  return b;
}
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn(() => builder()) } }));

test('the captain’s own team is found past the first 1000 captain rows (no duplicate team made)', async () => {
  const { captainsTeamNamed } = require('../controllers/bulkAdd.controller') as { captainsTeamNamed?: (u: string, s: string, n: string) => Promise<{ team_id: string } | null> };
  expect(typeof captainsTeamNamed).toBe('function');
  const got = await captainsTeamNamed!('cap', 'tt', 'tt corp a 852525');
  expect(got?.team_id).toBe('t2386');
  expect(calls.length).toBe(3); // 0–999, 1000–1999, 2000–2386
  expect(calls.every((c) => c.ordered && c.range)).toBe(true);
});

test('control: another sport’s or a deleted team of that name is not the captain’s team', async () => {
  const { captainsTeamNamed } = require('../controllers/bulkAdd.controller') as { captainsTeamNamed?: (u: string, s: string, n: string) => Promise<unknown> };
  expect(await captainsTeamNamed!('cap', 'chess', 'tt corp a 852525')).toBeNull();
  rows[2386]!.team.deleted_at = '2026-12-17' as unknown as null;
  expect(await captainsTeamNamed!('cap', 'tt', 'tt corp a 852525')).toBeNull();
  rows[2386]!.team.deleted_at = null;
});
