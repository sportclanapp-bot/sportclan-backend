/**
 * E64 decisions D-29.5 (L3 G7 F-028-2): one tournament whose leader boards fail to load (bad score_summary, a
 * timeout) hid ALL of the player's awards — the computed ones from every other tournament and the organiser's
 * too. Each tournament is caught on its own now (logged, left out), and the organiser's awards are read apart
 * from the computed ones, so either failing leaves the other.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
let client: any = db.client;
jest.mock('../utils/supabase', () => ({ get supabase() { return client; } }));
const ANIKET = '11111111-1111-4111-8111-111111111111';
const CUP = '33333333-3333-4333-8333-333333333333'; const BAD = '44444444-4444-4444-8444-444444444444'; const OLD = '55555555-5555-4555-8555-555555555555';
const TEAM = '66666666-6666-4666-8666-666666666666';
jest.mock('../controllers/features.controller', () => ({
  loadLeaders: jest.fn(async (id: string) => {
    if (id === '44444444-4444-4444-8444-444444444444') throw new Error('bad score_summary');
    return { slug: 'cricket', boards: [{ stat: 'player_of_tournament', rows: [{ user_id: '11111111-1111-4111-8111-111111111111', name: 'Aniket', team_name: null, value: 100 }] }], played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null };
  }),
}));
// eslint-disable-next-line import/first
import * as honours from '../controllers/honours.controller';

const forget = () => (honours as unknown as { forgetComputedAwards?: () => void }).forgetComputedAwards?.();
/** A client whose reads of `table` (or `.contains`, for the organiser's awards) throw. */
const failing = (what: { table?: string; contains?: boolean }) => ({
  from: (name: string) => {
    if (name === what.table) throw new Error(`${name} read failed`);
    const q = db.client.from(name);
    // (L3 DC-3: the read is a `filter('settings->awards', 'cs', …)` now; either form fails here.)
    if (what.contains) { q.contains = () => { throw new Error('settings scan failed'); }; q.filter = () => { throw new Error('settings scan failed'); }; }
    return q;
  },
  rpc: db.client.rpc,
});
let warn: jest.SpyInstance;
beforeEach(() => {
  forget();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  db = fakeDb({
    tournaments: [
      { id: CUP, name: 'Pune Cup', status: 'completed', end_date: '2026-12-08', settings: { v: 1, awards: [{ title: 'Man of the Series', user_id: ANIKET }] }, is_parent: false },
      { id: BAD, name: 'Broken Cup', status: 'completed', end_date: '2026-10-01', settings: { v: 1 }, is_parent: false },
      { id: OLD, name: 'Old Cup', status: 'completed', end_date: '2025-05-01', settings: { v: 1, awards: [{ title: 'Emerging player', user_id: ANIKET }] }, is_parent: false },
    ],
    tournament_squads: [CUP, BAD, OLD].map((t, i) => ({ id: `sq${i}`, tournament_id: t, team_id: TEAM, user_id: ANIKET, removed_at: null })),
    team_members: [], tournament_entries: [],
  });
  client = db.client;
});
afterEach(() => warn.mockRestore());
const lines = (a: Array<{ tournament_name: string; title: string; computed: boolean }>) => a.map((x) => `${x.tournament_name} · ${x.title}${x.computed ? ' (computed)' : ''}`);

test('one tournament fails: the others\' computed awards and every organiser\'s award still show', async () => {
  const a = await honours.awardHonoursOfUser(ANIKET);
  expect(lines(a)).toEqual([
    'Pune Cup · Player of the tournament (computed)',
    'Pune Cup · Man of the Series',
    'Old Cup · Player of the tournament (computed)',
    'Old Cup · Emerging player',
  ]);
});
test('the computed side fails as a whole: the organiser\'s awards still show', async () => {
  client = failing({ table: 'tournament_squads' });
  expect(lines(await honours.awardHonoursOfUser(ANIKET))).toEqual(['Pune Cup · Man of the Series', 'Old Cup · Emerging player']);
});
test('the organiser\'s awards fail: the computed ones still show', async () => {
  client = failing({ contains: true });
  expect(lines(await honours.awardHonoursOfUser(ANIKET))).toEqual(['Pune Cup · Player of the tournament (computed)', 'Old Cup · Player of the tournament (computed)']);
});
