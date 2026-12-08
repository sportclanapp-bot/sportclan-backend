/**
 * Voided-live (b) · VL-076 / 077: a voided match is not a match played (a live tournament may still go
 * back to upcoming) nor a result in (the tie-breaks can still change).
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
const id = (n: number) => `a7a7a7a7-a7a7-4a7a-8a7a-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2);
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's-fb', slug: 'football' })) }));
// eslint-disable-next-line import/first
import { updateTournament } from '../controllers/tournaments.controller';

const seed = (status: string, m: Record<string, unknown>) => {
  db = fakeDb({
    tournaments: [{ id: T, name: 'Cup', format: 'league', status, created_by: ORG, organizer_id: ORG, parent_id: null, is_parent: false, sport_id: 's-fb', settings: { v: 1 }, tiebreaker_rules: [], fixtures_generated: true, start_date: '2027-01-10', end_date: '2027-01-20' }],
    sports: [{ id: 's-fb', slug: 'football', is_active: true }], tournament_organisers: [], tournament_changes: [], tournament_entries: [], users: [{ id: ORG, name: 'Org' }],
    matches: [{ id: id(100), tournament_id: T, team_a_id: id(10), team_b_id: id(11), voided_at: V, ...m }],
  });
};
const call = async (body: object) => {
  const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
  await updateTournament({ userId: ORG, params: { id: T }, body, headers: {}, query: {} } as any, r);
  return r;
};

test('VL-076: only a voided match was live — the tournament can go back to upcoming', async () => {
  seed('live', { status: 'live', winner_team_id: null });
  const r = await call({ status: 'upcoming' });
  expect(r.body?.code).not.toBe('TOURNAMENT_STARTED');
  expect(r.statusCode).toBe(200);
});
test('VL-077: only a voided result is in — the tie-breaks can still change', async () => {
  seed('live', { status: 'completed', winner_team_id: id(10) });
  const r = await call({ tiebreaker_rules: ['goal_difference', 'head_to_head'] });
  expect(r.body?.code).not.toBe('TIEBREAKS_LOCKED');
  expect(r.statusCode).toBe(200);
});
