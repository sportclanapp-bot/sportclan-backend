/**
 * Voided-live (b) · VL-027 / 043 / 044 / 045: a voided match counts in no total — the monthly ranking
 * (its rating change kept for a restore) and the organiser's analytics (fixtures, completed, pending).
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
const id = (n: number) => `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, '0')}`;
const SP = id(900); const T = id(800); const ORG = id(1);
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'carrom' })) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), targetUserHidden: jest.fn(async () => false) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { getLeaderboard } from '../controllers/leaderboard.controller';
// eslint-disable-next-line import/first
import { getTournamentAnalytics } from '../controllers/features.controller';

const res = () => { const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; }); r.set = jest.fn(() => r); r.setHeader = jest.fn(() => r); return r; };

test('VL-027: a voided match’s rating change is not in the monthly ranking', async () => {
  const now = new Date().toISOString();
  const rh = (n: number, user: number, newR: number, voided: string | null) => ({ id: id(5000 + n), user_id: id(user), sport_id: SP, delta: 10, new_rating: newR, created_at: now, match: { id: id(7000 + n), voided_at: voided } });
  db = fakeDb({
    sports: [{ id: SP, slug: 'carrom', name: 'Carrom' }],
    users: [1, 2].map((n) => ({ id: id(n), name: `P${n}`, username: `p${n}`, city_id: null, is_test_seed: false, deleted_at: null })),
    user_sport_profiles: [], user_blocks: [],
    rating_history: [rh(1, 1, 1210, null), rh(2, 2, 1210, null), rh(3, 2, 1300, V)],
  });
  const r = res();
  await getLeaderboard({ userId: ORG, query: { sport_id: SP, period: 'monthly' }, headers: {} } as never, r);
  expect(r.statusCode).toBe(200);
  const p2 = r.body.leaderboard.find((x: any) => x.name === 'P2');
  expect([p2.rating, p2.matches_played]).toEqual([1210, 1]);
});

test('VL-043 / 044 / 045: voided fixtures are in no analytics count', async () => {
  const fx = (n: number, status: string, voided: string | null) => ({ id: id(100 + n), tournament_id: T, status, voided_at: voided });
  db = fakeDb({
    tournaments: [{ id: T, created_by: ORG }], tournament_entries: [],
    matches: [fx(1, 'completed', null), fx(2, 'scheduled', null), fx(3, 'completed', V), fx(4, 'live', V), fx(5, 'scheduled', V)],
  });
  const r = res();
  await getTournamentAnalytics({ userId: ORG, params: { id: T } } as never, r);
  expect(r.body).toEqual({ registrations_count: 0, matches_completed: 1, matches_pending: 1, completion_percentage: 50 });
});
