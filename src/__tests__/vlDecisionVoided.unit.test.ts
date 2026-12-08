/** Voided-live (b) · VL-P07: a voided match (even one voided while live) takes no decision — no replay, no award. */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../controllers/tournaments.controller', () => ({ ...jest.requireActual('../controllers/tournaments.controller'), advanceTournamentWinner: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';

const ID = '11111111-1111-4111-8111-111111111111';
const call = async (body: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await decideMatch({ userId: 'org', params: { id: ID }, body, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const seed = (voided_at: string | null) => {
  db = fakeDb({
    sports: [{ id: 's-fb', slug: 'football', is_active: true }],
    tournaments: [{ id: 'T', format: 'league', settings: {} }],
    matches: [{ id: ID, sport_id: 's-fb', tournament_id: 'T', created_by: 'org', status: 'live', round: null, group_label: null, next_match_id: null, winner_team_id: null,
      team_a_id: 'A', team_b_id: 'B', team_a_name: 'A', team_b_name: 'B', score_summary: { A: { score: 1 }, B: { score: 0 } }, rules: null, voided_at }],
    match_participants: [], tournament_hub_leases: [],
  });
};

test('VL-P07: a match voided while live is refused a decision, and stays as it was', async () => {
  seed('2026-12-08T06:00:00Z');
  const r = await call({ decision: 'stands', reason: 'Floodlights failed' });
  expect([r.statusCode, r.body?.code]).toEqual([409, 'MATCH_VOIDED']);
  expect(db.t('matches')[0]!.status).toBe('live');
});
test('control: the same match not voided can be decided', async () => {
  seed(null);
  const r = await call({ decision: 'stands', reason: 'Floodlights failed' });
  expect(r.body?.code).not.toBe('MATCH_VOIDED');
  expect(r.statusCode).toBe(200);
});
