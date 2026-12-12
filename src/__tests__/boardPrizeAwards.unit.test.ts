/**
 * Board group follow-up (Dipak, 12 Dec 2026) · SERVER GAP 4 of the app early log: the confirmed category prizes (BG-11 B)
 * go on the awards poster and the certificates — GET /tournaments/:id/awards carries `prizes`: each confirmed prize with a
 * winner, in the categories' listed order then by place, titled as printed ("Women · 1st · Trophy"), with the entry and
 * its players. Only what the organiser confirmed; a prize confirmed to nobody is left out; none confirmed → [].
 */
import { fakeDb } from './helpers/fakeSupabase';
import { confirmedPrizeAwards } from '../utils/prizeAwards';

const id = (n: number) => `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2);
const prizes = {
  onePrizeEach: true,
  categories: [
    { key: 'open', name: 'Open', who: {}, prizes: [{ place: 2, label: 'Medal' }, { place: 1, label: 'Trophy' }, { place: 3, label: 'Book' }] },
    { key: 'women', name: 'Women', who: { gender: 'female' }, prizes: [{ place: 1, label: 'Trophy' }] },
    { key: 'u14', name: 'Under 14', who: { maxAge: 14 }, prizes: [{ place: 1, label: 'Cup' }] },
  ],
  confirmed: [
    { category: 'women', place: 1, team_id: 'P2' }, { category: 'open', place: 1, team_id: 'P1' }, { category: 'open', place: 2, team_id: 'P3' },
    { category: 'open', place: 3, team_id: null }, // confirmed to nobody
  ],
};
let db = fakeDb({});
const mk = (settings: Record<string, unknown>) => fakeDb({
  tournaments: [{ id: T, created_by: ORG, parent_id: null, format: 'swiss', sport_id: 'sp-ch', settings: { v: 1, ...settings }, is_parent: false }],
  tournament_organisers: [], sports: [{ id: 'sp-ch', slug: 'chess' }],
  tournament_entries: [
    { id: 'e1', tournament_id: T, team_id: 'P1', status: 'approved' }, { id: 'e2', tournament_id: T, team_id: 'P2', status: 'approved' },
    { id: 'e3', tournament_id: T, team_id: 'P3', status: 'withdrawn' }, { id: 'e4', tournament_id: T, team_id: 'P4', status: 'approved' },
  ],
  teams: [{ id: 'P1', name: 'Asha' }, { id: 'P2', name: 'Bina' }, { id: 'P3', name: 'Chet & Dev' }, { id: 'P4', name: 'Esha' }],
  team_members: [{ id: 'm1', team_id: 'P1', user_id: 'U1' }, { id: 'm2', team_id: 'P2', user_id: 'U2' }, { id: 'm3', team_id: 'P3', user_id: 'U3' }, { id: 'm4', team_id: 'P3', user_id: 'U4' }],
  users: [{ id: 'U1', name: 'Asha' }, { id: 'U2', name: 'Bina' }, { id: 'U3', name: 'Chet' }, { id: 'U4', name: 'Dev' }],
});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess' })) }));
jest.mock('../controllers/features.controller', () => ({ loadLeaders: jest.fn(async () => ({ slug: 'chess', topWins: [], performers: [], leaders: null, boards: [], played: [], teamMap: new Map() })) }));
// eslint-disable-next-line import/first
import { getAwards } from '../controllers/awards.controller';

const run = async (userId: string) => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
  await getAwards({ userId, params: { id: T }, body: {}, query: {} } as any, r);
  return r;
};

describe('the lines', () => {
  const names = new Map([['P1', 'Asha'], ['P2', 'Bina'], ['P3', 'Chet & Dev']]);
  const players = new Map([['P3', [{ id: 'U3', name: 'Chet' }, { id: 'U4', name: 'Dev' }]]]);
  test('listed order, then place; titled as printed; nobody left out', () => {
    const a = confirmedPrizeAwards(prizes as never, names, players);
    expect(a.map((x) => [x.title, x.name])).toEqual([['Open · 1st · Trophy', 'Asha'], ['Open · 2nd · Medal', 'Chet & Dev'], ['Women · 1st · Trophy', 'Bina']]);
    expect(a[1]).toEqual({ category: 'open', category_name: 'Open', place: 2, label: 'Medal', title: 'Open · 2nd · Medal', team_id: 'P3', name: 'Chet & Dev', players: [{ id: 'U3', name: 'Chet' }, { id: 'U4', name: 'Dev' }] });
  });
  test('nothing confirmed → nothing (suggestions never show); no list → nothing', () => {
    expect(confirmedPrizeAwards({ ...prizes, confirmed: undefined } as never, names, players)).toEqual([]);
    expect(confirmedPrizeAwards(null, names, players)).toEqual([]);
  });
  test('a confirmed prize taken off the list is not shown', () => {
    expect(confirmedPrizeAwards({ ...prizes, categories: prizes.categories.slice(1) } as never, names, players).map((x) => x.title)).toEqual(['Women · 1st · Trophy']);
  });
});

describe('GET /awards', () => {
  test('carries the confirmed prizes with each entry’s players (a withdrawn winner keeps the prize the organiser gave)', async () => {
    db = mk({ prizes });
    const g = await run('U1');
    expect(g.statusCode).toBe(200);
    expect(g.body.prizes.map((x: any) => [x.title, x.name, x.players.map((p: any) => p.name)])).toEqual([
      ['Open · 1st · Trophy', 'Asha', ['Asha']], ['Open · 2nd · Medal', 'Chet & Dev', ['Chet', 'Dev']], ['Women · 1st · Trophy', 'Bina', ['Bina']],
    ]);
    expect(g.body.computed).toEqual([]);
  });
  test('no prizes confirmed → prizes: []', async () => {
    db = mk({ prizes: { ...prizes, confirmed: undefined } });
    expect((await run('U1')).body.prizes).toEqual([]);
    db = mk({});
    expect((await run('U1')).body.prizes).toEqual([]);
  });
});
