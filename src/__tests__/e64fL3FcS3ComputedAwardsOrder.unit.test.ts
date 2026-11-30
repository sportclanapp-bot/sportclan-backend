/**
 * E64 final L3 FC-S3: two stores of the computed award winners at once (two scorecard corrections in a finished
 * tournament, a second apart). Run 1 reads the leader boards before correction 2, run 2 after it; run 2 stores
 * first, then run 1 — and its older list (stamped when it finished) replaced the newer one. The stamp is now taken
 * before the boards are read, and a run never stores over a newer stamp.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const row = (name: string, value: number) => ({ stat: 'runs', rows: [{ user_id: '11111111-1111-4111-8111-111111111111', name, team_name: null, value }] });
let release1: () => void = () => undefined;
const loads: Array<() => Promise<unknown>> = [];
jest.mock('../controllers/features.controller', () => ({
  ...jest.requireActual('../controllers/features.controller'),
  loadLeaders: () => loads.shift()!(),
}));
// eslint-disable-next-line import/first
import { storeComputedAwards } from '../controllers/honours.controller';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f3';
const L = (boards: unknown[]) => ({ slug: 'cricket', boards, played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null });

afterEach(() => jest.useRealTimers());

test('the run that read the later results keeps its list, whichever stores last', async () => {
  db = fakeDb({ tournaments: [{ id: T, status: 'completed', is_parent: false, settings: { v: 1 } }] });
  jest.useFakeTimers({ now: Date.parse('2026-12-01T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  // Run 1 reads the boards before correction 2 (151 runs) and is slow; run 2 reads them after it (154 runs).
  loads.push(() => new Promise((ok) => { release1 = () => ok(L([row('Before the fix', 151)])); }));
  loads.push(async () => L([row('After the fix', 154)]));
  const run1 = storeComputedAwards(T);
  for (let i = 0; i < 50 && loads.length === 2; i++) await Promise.resolve(); // until run 1 is reading the boards
  expect(loads).toHaveLength(1);
  jest.setSystemTime(Date.parse('2026-12-01T10:00:01Z'));
  await storeComputedAwards(T); // run 2 stores first
  jest.setSystemTime(Date.parse('2026-12-01T10:00:02Z'));
  release1();
  await run1; // then run 1 finishes
  const s = db.t('tournaments')[0]!.settings;
  expect(s.computed_awards.list).toEqual([{ title: 'Most runs', value: '154 runs', user_ids: ['11111111-1111-4111-8111-111111111111'] }]);
  expect(s.computed_awards.at).toBe('2026-12-01T10:00:01.000Z');
});

test('one run on its own stores its list, stamped when it started', async () => {
  db = fakeDb({ tournaments: [{ id: T, status: 'completed', is_parent: false, settings: { v: 1, computed_awards: { at: '2026-11-30T10:00:00.000Z', list: [] } } }] });
  jest.useFakeTimers({ now: Date.parse('2026-12-01T11:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  loads.push(async () => L([row('Only run', 99)]));
  await storeComputedAwards(T);
  expect(db.t('tournaments')[0]!.settings.computed_awards).toEqual({ at: '2026-12-01T11:00:00.000Z', list: [{ title: 'Most runs', value: '99 runs', user_ids: ['11111111-1111-4111-8111-111111111111'] }] });
});
