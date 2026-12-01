/**
 * E64 decisions · L3 DC-8: a level "result stands" kept a winner_side already in the summary (an earlier
 * /complete, an outbox replay), so a draw (result_type 'draw') still named a winner. It is cleared now.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `ffffffff-ffff-4fff-8fff-${String(n).padStart(12, '0')}`;
const ORG = id(2); const M = id(10);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'football' })), normSportSlug: (s: string) => s }));
jest.mock('../utils/knockout', () => ({ isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../controllers/tournaments.controller', () => ({ advanceTournamentWinner: jest.fn(async () => undefined), tournamentSettingsOf: jest.fn(async () => ({})) }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';

const run = async (body: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await decideMatch({ userId: ORG, params: { id: M }, body, query: {} } as any, r);
  return r;
};
const base = { id: M, sport_id: 'sp', tournament_id: null, created_by: ORG, status: 'abandoned', is_ranked: false, round: null, group_label: null, next_match_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Camp XI', team_b_name: 'Hill Boys', format: null };

test('level, with a winner_side left in the summary: the draw names no winner', async () => {
  db = fakeDb({ matches: [{ ...base, score_summary: { A: { score: 2 }, B: { score: 2 }, winner_side: 'A' } }] });
  expect((await run({ decision: 'stands', reason: 'Rain' })).statusCode).toBe(200);
  const m = db.t('matches')[0]!;
  expect(m.result_type).toBe('draw');
  expect(m.score_summary.winner_side).toBeNull();
});
test('level, nothing there: nothing added', async () => {
  db = fakeDb({ matches: [{ ...base, score_summary: { A: { score: 1 }, B: { score: 1 } } }] });
  await run({ decision: 'stands', reason: 'Rain' });
  expect(db.t('matches')[0]!.score_summary.winner_side).toBeUndefined();
});
