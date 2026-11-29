/**
 * E64-028 (E2E cricket 64, 29 Nov 2026) · Aniket Pawar was Player of the tournament (computed) and Man of the
 * Series (the organiser's award, linked to his account), but his profile's HONOURS listed only "Champion".
 * GET /users/:id/honours now also answers `awards` (a separate list; an older app reads `honours` only).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), targetUserHidden: jest.fn(async () => false) }));
const mockBoards: Record<string, Array<{ stat: string; rows: Array<{ user_id: string | null; name: string; team_name: string | null; value: number }> }>> = {};
jest.mock('../controllers/features.controller', () => ({
  loadLeaders: jest.fn(async (id: string) => ({ slug: 'cricket', boards: mockBoards[id] ?? [], played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null })),
}));

// eslint-disable-next-line import/first
import { awardHonoursOfUser, getUserHonours, pickedAwardsOf } from '../controllers/honours.controller';

const ANIKET = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CUP = '33333333-3333-4333-8333-333333333333';
const OLD = '44444444-4444-4444-8444-444444444444';
const LIVE = '55555555-5555-4555-8555-555555555555';
const TEAM = '66666666-6666-4666-8666-666666666666';

beforeEach(() => {
  for (const k of Object.keys(mockBoards)) delete mockBoards[k];
  mockBoards[CUP] = [
    { stat: 'player_of_tournament', rows: [{ user_id: ANIKET, name: 'Aniket Pawar', team_name: 'Undri United', value: 159 }, { user_id: OTHER, name: 'X', team_name: null, value: 100 }] },
    { stat: 'runs', rows: [{ user_id: OTHER, name: 'Manav Sawant', team_name: null, value: 154 }, { user_id: ANIKET, name: 'Aniket Pawar', team_name: null, value: 109 }] },
  ];
  db = fakeDb({
    tournaments: [
      { id: CUP, name: 'Pune Premier Gully Cup 2026', status: 'completed', end_date: '2026-12-08', settings: { awards: [{ title: 'Man of the Series', user_id: ANIKET }, { title: 'Best fielder', user_id: OTHER }] } },
      { id: OLD, name: 'Old Cup', status: 'completed', end_date: '2025-05-01', settings: { awards: [{ title: 'Emerging player', user_id: ANIKET }] } },
      { id: LIVE, name: 'Live Cup', status: 'live', end_date: '2026-12-20', settings: { awards: [{ title: 'Best batter', user_id: ANIKET }] } },
    ],
    tournament_squads: [{ id: 'sq1', tournament_id: CUP, team_id: TEAM, user_id: ANIKET, removed_at: null }],
    team_members: [], tournament_entries: [],
    users: [{ id: ANIKET, name: 'Aniket Pawar' }],
    matches: [], teams: [],
  });
});

describe('E64-028 a player’s individual awards', () => {
  test('the organiser’s awards linked to him and the computed ones he won, completed tournaments only, newest first', async () => {
    const a = await awardHonoursOfUser(ANIKET);
    expect(a.map((x) => [x.tournament_name, x.title, x.computed])).toEqual([
      ['Pune Premier Gully Cup 2026', 'Player of the tournament', true],
      ['Pune Premier Gully Cup 2026', 'Man of the Series', false],
      ['Old Cup', 'Emerging player', false],
    ]);
    expect(a[0].value).toBe('159 pts');
  });
  test('someone else’s award, a board he didn’t top, and a live tournament are not his', async () => {
    const titles = (await awardHonoursOfUser(ANIKET)).map((x) => x.title);
    expect(titles).not.toContain('Best fielder');
    expect(titles).not.toContain('Most runs');
    expect(titles).not.toContain('Best batter');
  });
  test('pure: only this account’s titles', () => {
    expect(pickedAwardsOf(ANIKET, [{ id: CUP, name: 'C', end_date: null, start_date: null, updated_at: null, settings: { awards: [{ title: 'A', user_id: ANIKET }, { title: 'B', name: 'Someone' }] } }]).map((x) => x.title)).toEqual(['A']);
  });
  test('the endpoint answers honours AND awards', async () => {
    const r: any = { statusCode: 200 };
    r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
    r.json = jest.fn((b: unknown) => { r.body = b; return r; });
    await getUserHonours({ userId: OTHER, params: { id: ANIKET } } as never, r);
    expect(r.statusCode).toBe(200);
    expect(Array.isArray(r.body.honours)).toBe(true);
    expect(r.body.awards.length).toBe(3);
  });
});
