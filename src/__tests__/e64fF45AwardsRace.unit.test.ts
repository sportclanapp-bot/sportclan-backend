/**
 * E64 final gaps · item 45 (Dipak, 1 Dec 2026: fix the awards race; stored awards stay as they are). L3 DC-7:
 * storing a completed tournament's computed award winners (settings.computed_awards, D-29.4) and the organiser
 * saving picked awards (settings.awards) each read the whole settings object and wrote it back, so the one landing
 * second dropped the other's key. Here the two writes are interleaved deterministically: the second runs to its end
 * between the first one's read and its write. Both keys must survive, whichever goes first; nothing stored is
 * recomputed.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
/** One write of tournaments.settings, when armed, waits for `interleave` to run to its end before it lands. */
let interleave: Array<() => Promise<unknown>> = [];
let writes = 0;
const client = {
  from(name: string) {
    const b = db.client.from(name);
    if (name !== 'tournaments') return b;
    const update = b.update;
    b.update = (set: Record<string, unknown>) => {
      const q = update(set);
      if (!('settings' in set)) return q;
      writes++;
      const other = interleave.shift();
      if (other) {
        const then = q.then;
        q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => other().then(() => then(ok, bad), bad);
      }
      return q;
    };
    return b;
  },
  rpc: (...a: unknown[]) => (db.client.rpc as (...x: unknown[]) => unknown)(...a),
};
jest.mock('../utils/supabase', () => ({ get supabase() { return client; } }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'cricket' })), normSportSlug: (s: string) => s }));
const ANIKET = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const boards = [
  { stat: 'player_of_tournament', rows: [{ user_id: ANIKET, name: 'Aniket Pawar', team_name: 'Undri United', value: 159 }] },
  { stat: 'runs', rows: [{ user_id: OTHER, name: 'Manav Sawant', team_name: null, value: 154 }] },
];
const mockLoad = jest.fn(async (_id: string) => ({ slug: 'cricket', boards, played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null }));
jest.mock('../controllers/features.controller', () => ({ ...jest.requireActual('../controllers/features.controller'), loadLeaders: (id: string) => mockLoad(id) }));

// eslint-disable-next-line import/first
import { storeComputedAwards } from '../controllers/honours.controller';
// eslint-disable-next-line import/first
import { setAwards } from '../controllers/awards.controller';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000045';
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000045';
const PICKED = [{ title: 'Man of the Series', user_id: ANIKET }];
const COMPUTED = [
  { title: 'Player of the tournament', value: '159 pts', user_ids: [ANIKET] },
  { title: 'Most runs', value: '154 runs', user_ids: [OTHER] },
];
const saveAwards = async (awards: unknown) => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (x: unknown) => { r.body = x; return r; };
  await setAwards({ userId: ORG, params: { id: T }, body: { awards }, query: {} } as any, r);
  return r;
};
const settings = () => db.t('tournaments')[0]!.settings;

beforeEach(() => {
  interleave = []; writes = 0; mockLoad.mockClear();
  db = fakeDb({
    sports: [{ id: 'cr', slug: 'cricket' }],
    tournament_organisers: [],
    tournaments: [{ id: T, name: 'Pune Cup', format: 'knockout', sport_id: 'cr', created_by: ORG, status: 'completed', is_parent: false, parent_id: null, settings: { v: 1, thirdPlace: true } }],
  });
});

test('the organiser saves picked awards between the completion\'s read and its write: both kept', async () => {
  interleave = [async () => expect((await saveAwards(PICKED)).statusCode).toBe(200)];
  await storeComputedAwards(T);
  expect(settings().awards).toEqual(PICKED);
  expect(settings().computed_awards.list).toEqual(COMPUTED);
  expect(settings().thirdPlace).toBe(true);
});

test('the computed awards are stored between the organiser\'s read and write: both kept, the stored ones as stored', async () => {
  let stored: unknown = null;
  interleave = [async () => { stored = await storeComputedAwards(T); }];
  const r = await saveAwards(PICKED);
  expect(r.statusCode).toBe(200);
  expect(r.body.picked.map((p: { title: string }) => p.title)).toEqual(['Man of the Series']);
  expect(settings().awards).toEqual(PICKED);
  expect(settings().computed_awards).toEqual(stored); // carried over as it was stored, not worked out again
  expect(mockLoad).toHaveBeenCalledTimes(1);
  expect(settings().thirdPlace).toBe(true);
});

test('no race: one write each, nothing re-read', async () => {
  await storeComputedAwards(T);
  expect((await saveAwards(PICKED)).statusCode).toBe(200);
  expect(writes).toBe(2);
  expect(settings().awards).toEqual(PICKED);
  expect(settings().computed_awards.list).toEqual(COMPUTED);
});

test('settings that change on every try: the awards aren\'t saved over them (a refusal, the other write kept)', async () => {
  // L3 FC-S1: every writer stamps a new revision (`rev`) with its write, so the other writer here does too.
  const bump = (n: number) => async () => { db.t('tournaments')[0]!.settings = { ...settings(), rev: `r${n}`, computed_awards: { at: `t${n}`, list: [] } }; };
  interleave = Array.from({ length: 20 }, (_, n) => bump(n));
  const r = await saveAwards(PICKED);
  expect(r.statusCode).toBe(500);
  expect(r.body.error).toBe('Couldn’t save the awards.');
  expect(settings().awards).toBeUndefined();
  expect(settings().computed_awards.at).toMatch(/^t\d+$/);
});
