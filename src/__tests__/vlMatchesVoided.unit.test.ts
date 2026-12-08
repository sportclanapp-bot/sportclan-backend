/**
 * Voided-live (b) · VL-P15 / P20 / P21: a match voided while live is in the player's history (the server
 * fallback); voiding a voided match again is the same success however old it is; a voided result
 * can't be corrected.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { matchHistory, voidMatch, startCorrection } from '../controllers/matches.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const M = '22222222-2222-4222-8222-222222222222';
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };

test('VL-P15: history (server fallback) lists a match voided while live; a plain live match is not history', async () => {
  const mm = (n: number, status: string, voided_at: string | null) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, status, voided_at, completed_at: null, updated_at: '2026-12-0' + n, scheduled_at: '2026-12-0' + n, team_a_name: 'A', team_b_name: 'B', team_a_id: null, team_b_id: null, tournament_id: null, is_ranked: false, umpire_id: null });
  db = fakeDb({
    matches: [mm(1, 'completed', null), mm(2, 'live', V), mm(3, 'live', null)],
    match_participants: [1, 2, 3].map((n) => ({ match_id: `00000000-0000-4000-8000-00000000000${n}`, user_id: ME, team_side: 'A' })),
  });
  const r = res();
  await matchHistory({ userId: ME, query: {} } as any, r);
  expect(r.statusCode).toBe(200);
  expect(r.body.matches.map((x: any) => x.id.slice(-1)).sort()).toEqual(['1', '2']);
  expect(r.body.voided_count).toBe(1);
});

test('VL-P20: voiding an already-voided match again is the same success, even past the void window', async () => {
  const old = new Date(Date.now() - 30 * 864e5).toISOString();
  db = fakeDb({ sports: [{ id: 's', slug: 'football' }], matches: [{ id: M, sport_id: 's', created_by: ME, status: 'completed', completed_at: old, updated_at: old, scheduled_at: old, tournament_id: null, voided_at: old, team_a_id: 'A', team_b_id: 'B', score_summary: {} }] });
  const r = res();
  await voidMatch({ userId: ME, params: { id: M }, body: { reason: 'tapped twice' } } as any, r);
  expect([r.statusCode, r.body.already_voided]).toEqual([200, true]);
  expect(db.t('matches')[0]!.voided_at).toBe(old);
});

test('VL-P21: a voided result can’t be corrected (restore it first)', async () => {
  const now = new Date().toISOString();
  db = fakeDb({
    sports: [{ id: 's', slug: 'cricket' }], tournaments: [{ id: 'T', created_by: ME }], tournament_changes: [], match_events: [], rating_history: [], users: [{ id: ME, name: 'Org' }],
    matches: [{ id: M, sport_id: 's', created_by: ME, status: 'completed', completed_at: now, updated_at: now, scheduled_at: now, tournament_id: 'T', voided_at: V, team_a_id: 'A', team_b_id: 'B', team_a_name: 'A', team_b_name: 'B', winner_team_id: 'A', score_summary: {}, group_label: 'G', next_match_id: null, loser_next_match_id: null }],
  });
  const r = res();
  await startCorrection({ userId: ME, params: { id: M }, body: { reason: 'wrong scorer' } } as any, r);
  expect([r.statusCode, r.body.code]).toEqual([409, 'MATCH_VOIDED']);
  expect(db.t('tournament_changes')).toHaveLength(0);
});
