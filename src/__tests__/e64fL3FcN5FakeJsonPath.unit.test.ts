/**
 * E64 final L3 FC-N5: the test helper's fake Supabase compared a json key (`settings->k`) unlike jsonb for scalars and
 * JSON null: a JSON string never matched `eq."abc"` (it compared abc with "abc"), and `is null` also matched a key
 * holding JSON null (Postgres: `settings->'k' IS NULL` only for a missing key). A guarded scalar key would then test
 * differently from production. `->>` (as text) is unchanged: SQL NULL for a missing key and for JSON null.
 */
import { fakeDb } from './helpers/fakeSupabase';

const db = fakeDb({ t: [
  { id: 'str', settings: { k: 'abc' } },
  { id: 'num', settings: { k: 3 } },
  { id: 'nul', settings: { k: null } },
  { id: 'obj', settings: { k: { b: 1, a: [1, 2] } } },
  { id: 'none', settings: {} },
] });
const ids = async (q: PromiseLike<{ data: unknown }>) => (((await q).data ?? []) as Array<{ id: string }>).map((r) => r.id).sort();
const from = () => db.client.from('t').select('id');

test('`->` eq compares as jsonb: a string, a number, JSON null, an object (key order aside)', async () => {
  expect(await ids(from().filter('settings->k', 'eq', '"abc"'))).toEqual(['str']);
  expect(await ids(from().filter('settings->k', 'eq', '3'))).toEqual(['num']);
  expect(await ids(from().filter('settings->k', 'eq', 'null'))).toEqual(['nul']);
  expect(await ids(from().filter('settings->k', 'eq', '{"a":[1,2],"b":1}'))).toEqual(['obj']);
});

test('`->` is null: only a missing key (a key holding JSON null is not SQL NULL)', async () => {
  expect(await ids(from().is('settings->k', null))).toEqual(['none']);
});

test('`->>` (as text) is null: a missing key and JSON null; eq compares text', async () => {
  expect(await ids(from().is('settings->>k', null))).toEqual(['none', 'nul']);
  expect(await ids(from().eq('settings->>k', 'abc'))).toEqual(['str']);
});
