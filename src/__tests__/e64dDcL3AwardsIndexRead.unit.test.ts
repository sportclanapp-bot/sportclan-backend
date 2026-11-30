/**
 * E64 decisions · L3 DC-3: the profile's organiser-awards read (`.contains('settings', { awards: [...] })`)
 * tested every completed tournament's whole settings — no index can answer that. It asks about the awards list
 * itself now (`settings->awards cs [...]`), which migration 179's GIN index (on `settings->'awards'`, completed
 * tournaments) answers; without the index it still works, as a scan. Same awards found.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
const reads: string[] = [];
jest.mock('../utils/supabase', () => ({
  get supabase() {
    return {
      from: (t: string) => {
        const q = db.client.from(t);
        const contains = q.contains; const filter = q.filter;
        q.contains = (c: string, v: unknown) => { reads.push(`${t}:contains:${c}`); return contains(c, v); };
        q.filter = (c: string, op: string, v: unknown) => { reads.push(`${t}:${op}:${c}`); return filter(c, op, v); };
        return q;
      },
      rpc: db.client.rpc,
    };
  },
}));
jest.mock('../controllers/features.controller', () => ({ loadLeaders: jest.fn(async () => null) }));
// eslint-disable-next-line import/first
import { awardHonoursOfUser } from '../controllers/honours.controller';

const ME = '11111111-1111-4111-8111-111111111111'; const OTHER = '22222222-2222-4222-8222-222222222222';
const tid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
beforeEach(() => {
  reads.length = 0;
  db = fakeDb({
    tournaments: [
      { id: tid(1), name: 'Pune Cup', status: 'completed', end_date: '2026-11-01', settings: { v: 1, awards: [{ title: 'Man of the Series', user_id: ME }, { title: 'Best fielder', user_id: OTHER }] } },
      { id: tid(2), name: 'Live Cup', status: 'live', end_date: '2026-12-01', settings: { v: 1, awards: [{ title: 'Best batter', user_id: ME }] } },
      { id: tid(3), name: 'Old Cup', status: 'completed', end_date: '2025-01-01', settings: { v: 1, awards: [{ title: 'Emerging player', user_id: ME }], computed_awards: { at: 'x', list: [] } } },
    ],
    tournament_squads: [], team_members: [], tournament_entries: [],
  });
});

test('the organiser\'s awards are found through the awards list (what the index answers), not the whole settings', async () => {
  const a = await awardHonoursOfUser(ME);
  expect(a.map((x) => x.title)).toEqual(['Man of the Series', 'Emerging player']);
  expect(reads).toContain('tournaments:cs:settings->awards');
  expect(reads.filter((r) => r.startsWith('tournaments:contains:settings'))).toEqual([]);
});
