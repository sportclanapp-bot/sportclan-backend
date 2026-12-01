/**
 * E64 final L3 FC-S1: the guarded settings write put both award lists, in full, into the PATCH URL
 * (`settings->awards=eq.<the whole list>`, URL-encoded: a Devanagari letter is 9 characters). An organiser who gives
 * many awards in Marathi passed the proxies' URL limits (8–16 KB): every save of the awards, and every store of the
 * computed winners, failed. The write now compares a short revision stamp: the URL stays the same size whatever
 * the lists hold. Measured with the real postgrest-js client (its fetch answered here, nothing leaves the process).
 */
import { createClient } from '@supabase/supabase-js';

type Row = Record<string, any>;
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1';
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-0000000000f1';
const USER = '11111111-1111-4111-8111-1111111111f1';
let row: Row = {};
const urls: Array<{ method: string; url: string }> = [];
const fetchStub = async (input: any, init?: any) => {
  const url = String(input);
  const method = (init?.method ?? 'GET').toUpperCase();
  urls.push({ method, url });
  const accept = String(new Headers(init?.headers).get('Accept') ?? '');
  const one = accept.includes('vnd.pgrst.object');
  let body: unknown = [];
  if (url.includes('/rest/v1/tournaments')) {
    if (method === 'PATCH') { Object.assign(row, JSON.parse(String(init?.body))); body = one ? row : [row]; }
    else body = one ? row : [row];
  } else body = one ? null : [];
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const client = createClient('http://pgrst.test', 'service-key', { auth: { persistSession: false }, global: { fetch: fetchStub as typeof fetch } });
jest.mock('../utils/supabase', () => ({ get supabase() { return client; } }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'cricket' })), normSportSlug: (s: string) => s }));
const boards = [{ stat: 'player_of_tournament', rows: Array.from({ length: 30 }, (_, i) => ({ user_id: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`, name: 'खेळाडू', team_name: null, value: 100 })) }];
jest.mock('../controllers/features.controller', () => ({ ...jest.requireActual('../controllers/features.controller'), loadLeaders: async () => ({ slug: 'cricket', boards, played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null }) }));

// eslint-disable-next-line import/first
import { setAwards } from '../controllers/awards.controller';
// eslint-disable-next-line import/first
import { storeComputedAwards } from '../controllers/honours.controller';

const marathi = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `सर्वोत्तम क्षेत्ररक्षक ${i + 1}`, user_id: USER }));
const LIMIT = 2000; // well under any proxy's limit; the old URL was 23 000+ characters with 80 awards
const patchUrls = () => urls.filter((u) => u.method === 'PATCH').map((u) => u.url);

beforeEach(() => {
  urls.length = 0;
  row = { id: T, created_by: ORG, parent_id: null, format: 'knockout', sport_id: 'cr', status: 'completed', is_parent: false,
    settings: { v: 1, awards: marathi(80), computed_awards: { at: '2026-11-30T10:00:00.000Z', list: [{ title: 'सर्वोत्तम खेळाडू', value: '100 pts', user_ids: boards[0]!.rows.map((r) => r.user_id) }] } } };
});

test('saving 80 picked awards (Marathi titles) over 80 stored ones: the write\'s URL stays short', async () => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await setAwards({ userId: ORG, params: { id: T }, body: { awards: marathi(80) }, query: {} } as any, r);
  expect(r.statusCode).toBe(200);
  expect(patchUrls()).toHaveLength(1);
  expect(patchUrls()[0]!.length).toBeLessThan(LIMIT);
});

test('storing the computed winners beside 80 Marathi picked awards: the write\'s URL stays short', async () => {
  await storeComputedAwards(T);
  expect(patchUrls()).toHaveLength(1);
  expect(patchUrls()[0]!.length).toBeLessThan(LIMIT);
  expect(row.settings.awards).toHaveLength(80);
});
