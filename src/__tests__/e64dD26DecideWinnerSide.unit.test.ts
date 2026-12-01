/**
 * E64 decisions D-26 (G4-001): a casual match between TYPED names (no team rows) decided "result stands" (the side
 * ahead wins) or "awarded" stored status completed and a result naming the winner, but no winner at all: no
 * winner_team_id (there is no team) and no score_summary.winner_side. It now keeps the side, as /complete does.
 * Registered-team decisions keep their winner_team_id, as before.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `ffffffff-ffff-4fff-8fff-${String(n).padStart(12, '0')}`;
const ORG = id(2); const M = id(10); const TA = id(20); const TB = id(21);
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
const typed = { id: M, sport_id: 'sp', tournament_id: null, created_by: ORG, status: 'abandoned', round: null, group_label: null, next_match_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Camp XI', team_b_name: 'Hill Boys', format: null, score_summary: { A: { score: 1 }, B: { score: 3 } } };
const stored = () => db.t('matches')[0]!;

describe('typed names', () => {
  beforeEach(() => { db = fakeDb({ matches: [{ ...typed }] }); });
  test('result stands: the side ahead is stored as the winner side', async () => {
    const r = await run({ decision: 'stands', reason: 'Rain' });
    expect(r.statusCode).toBe(200);
    expect(stored().status).toBe('completed');
    expect(stored().result_type).toBe('decisive');
    expect(stored().winner_team_id).toBeNull();
    expect(stored().score_summary.winner_side).toBe('B');
    expect(stored().score_summary.result).toBe('Hill Boys won 3–1 (result stands)');
  });
  test('awarded: the side it is awarded to is stored as the winner side', async () => {
    const r = await run({ decision: 'awarded', reason: 'No-show', winner_side: 'A', score: { A: 3, B: 0 } });
    expect(r.statusCode).toBe(200);
    expect(stored().result_type).toBe('awarded');
    expect(stored().winner_team_id).toBeNull();
    expect(stored().score_summary.winner_side).toBe('A');
    expect(stored().score_summary.result).toMatch(/^Camp XI awarded the match/);
  });
  test('a level result that stands has no winner side', async () => {
    db = fakeDb({ matches: [{ ...typed, score_summary: { A: { score: 2 }, B: { score: 2 } } }] });
    await run({ decision: 'stands', reason: 'Rain' });
    expect(stored().result_type).toBe('draw');
    expect(stored().score_summary.winner_side).toBeUndefined();
  });
});

test('registered teams: unchanged (winner_team_id, no side added)', async () => {
  db = fakeDb({ matches: [{ ...typed, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null }], teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }] });
  await run({ decision: 'stands', reason: 'Rain' });
  expect(stored().winner_team_id).toBe(TB);
  expect(stored().result_type).toBe('decisive');
  expect(stored().score_summary.winner_side).toBeUndefined();
  expect(stored().score_summary.result).toBe('Tigers won 3–1 (result stands)');
});
