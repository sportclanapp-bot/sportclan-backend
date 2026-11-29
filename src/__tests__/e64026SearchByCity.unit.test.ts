/**
 * E64-026 (E2E cricket 64, 29 Nov 2026) · Search › Umpires: "Pune" found nobody though all 7 umpires live in
 * Pune — the people-by-role tabs (umpires, coaches, businesses, clubs…) matched name and username only. A
 * search that is exactly a city's name now also finds the people of that city.
 */
type Q = string[];
let mockLog: Q[] = [];
let mockCities: Array<{ id: string }> = [];
jest.mock('../utils/supabase', () => {
  const start = (t: string) => {
    const q: string[] = [`from:${t}`];
    mockLog.push(q);
    const chain: any = {};
    for (const m of ['select', 'in', 'not', 'eq', 'neq', 'is', 'limit', 'maybeSingle', 'single', 'order', 'or', 'ilike', 'range', 'gte', 'gt', 'lt']) {
      chain[m] = jest.fn((...a: unknown[]) => { q.push(`${m}:${JSON.stringify(a)}`); return chain; });
    }
    chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(ok(t === 'cities' ? { data: mockCities, error: null } : { data: [], error: null }));
    return chain;
  };
  return { supabase: { from: jest.fn(start), rpc: jest.fn(async () => ({ data: null, error: null })) } };
});
jest.mock('../utils/blocks', () => ({ blockedUserIds: jest.fn(async () => new Set()), excludeIds: (q: unknown) => q }));
jest.mock('../utils/testContent', () => ({ hideTestFor: jest.fn(async () => false), excludeTest: (q: unknown) => q, excludeTestEmbed: (q: unknown) => q, noTest: (q: unknown) => q }));

// eslint-disable-next-line import/first
import * as search from '../controllers/search.controller';

const PUNE = '11111111-1111-4111-8111-111111111111';
const run = async (q: string, tab: string) => {
  mockLog = [];
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  const fn = (search as any).search ?? (search as any).globalSearch ?? (search as any).searchAll;
  await fn({ query: { q, tab }, userId: 'me', headers: {}, get: () => undefined, header: () => undefined }, r);
  return r;
};
const usersOr = () => mockLog.find((q) => q[0] === 'from:users')?.find((c) => c.startsWith('or:')) ?? '';

describe('E64-026 a city name finds the people there', () => {
  test('Umpires: "Pune" also matches city_id in Pune', async () => {
    mockCities = [{ id: PUNE }];
    const r = await run('Pune', 'umpires');
    expect(r.statusCode).toBe(200);
    expect(usersOr()).toContain(`city_id.in.(${PUNE})`);
    expect(usersOr()).toContain('name.ilike.');
  });
  test('the other people-by-role tabs too (coaches, businesses)', async () => {
    mockCities = [{ id: PUNE }];
    await run('pune', 'coaches');
    expect(usersOr()).toContain(`city_id.in.(${PUNE})`);
    await run('pune', 'businesses');
    expect(usersOr()).toContain(`city_id.in.(${PUNE})`);
  });
  test('not a city: name and username only, as before', async () => {
    mockCities = [];
    await run('Anil', 'umpires');
    expect(usersOr()).not.toContain('city_id');
  });
  test('the city lookup is an exact name (no wildcards), so "an" doesn’t pull in Bangalore', async () => {
    mockCities = [];
    await run('an', 'umpires');
    const cityQ = mockLog.find((q) => q[0] === 'from:cities')!;
    expect(cityQ.find((c) => c.startsWith('ilike:'))).toBe('ilike:["name","an"]');
  });
  test('cityIdsNamed: blank or one letter asks nothing', async () => {
    mockLog = [];
    expect(await search.cityIdsNamed(' ')).toEqual([]);
    expect(await search.cityIdsNamed('P')).toEqual([]);
    expect(mockLog.length).toBe(0);
  });
});
