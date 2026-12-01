/**
 * E64 decisions · L3 DC-2. D-26 was approved for typed-names CASUAL decisions: a ranked singles match (no team
 * rows, but ranked) decided "result stands" or "awarded" now keeps what it stored before (no winner_side).
 * And a decided result (stands / awarded) pays no win coins: decideMatch never paid any, but a void then a
 * restore of a decided ranked match paid 5 ("Win coins back · … (match restored)"). A played result still does.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `ffffffff-ffff-4fff-8fff-${String(n).padStart(12, '0')}`;
const ORG = id(2); const M = id(10); const TA = id(20); const TB = id(21); const PA = id(30); const PB = id(31);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'badminton' })), normSportSlug: (s: string) => s }));
jest.mock('../utils/knockout', () => ({ isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../controllers/tournaments.controller', () => ({ advanceTournamentWinner: jest.fn(async () => undefined), tournamentSettingsOf: jest.fn(async () => ({})) }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
const paid: Array<{ userId: string; coins: number }> = [];
jest.mock('../utils/coins', () => ({ ...jest.requireActual('../utils/coins'), awardCoins: jest.fn(async (userId: string, _k: string, coins: number) => { paid.push({ userId, coins }); return { ok: true }; }) }));
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';
// eslint-disable-next-line import/first
import { reconcileWinCoins } from '../utils/winCoins';

const run = async (body: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await decideMatch({ userId: ORG, params: { id: M }, body, query: {} } as any, r);
  return r;
};
const singles = { id: M, sport_id: 'sp', tournament_id: null, created_by: ORG, status: 'abandoned', is_ranked: true, round: null, group_label: null, next_match_id: null, team_a_id: null, team_b_id: null, team_a_name: 'Ravi', team_b_name: 'Amit', format: null, score_summary: { A: { sets: [21, 10] }, B: { sets: [15, 21] }, team_a_score: 1, team_b_score: 2 } };
const seed = (m: object, extra: Record<string, any[]> = {}) => {
  db = fakeDb({
    matches: [{ ...singles, ...m }],
    match_participants: [{ id: 'p1', match_id: M, user_id: PA, team_side: 'A' }, { id: 'p2', match_id: M, user_id: PB, team_side: 'B' }],
    users: [{ id: PA, coin_balance: 20 }, { id: PB, coin_balance: 20 }], coin_events: [],
    ...extra,
  });
};
beforeEach(() => { paid.length = 0; });

describe('D-26 is for casual matches', () => {
  test('ranked singles, result stands: no winner_side stored', async () => {
    seed({});
    expect((await run({ decision: 'stands', reason: 'Rain' })).statusCode).toBe(200);
    expect(db.t('matches')[0]!.score_summary.winner_side).toBeUndefined();
  });
  test('ranked singles, awarded: no winner_side stored', async () => {
    seed({});
    expect((await run({ decision: 'awarded', reason: 'No-show', winner_side: 'A', score: { A: 2, B: 0 } })).statusCode).toBe(200);
    expect(db.t('matches')[0]!.score_summary.winner_side).toBeUndefined();
  });
  test('a casual typed-names match still keeps its side', async () => {
    seed({ is_ranked: false });
    await run({ decision: 'stands', reason: 'Rain' });
    expect(db.t('matches')[0]!.score_summary.winner_side).toBe('B');
  });
});

describe('win coins and a decided result', () => {
  const decidedRanked = { status: 'completed', is_ranked: true, team_a_id: TA, team_b_id: TB, winner_team_id: TB, voided_at: null, score_summary: { decision: { kind: 'stands' } } };
  test('a decided ranked match restored after a void: no coins paid', async () => {
    seed(decidedRanked);
    await reconcileWinCoins(M);
    expect(paid).toEqual([]);
  });
  test('awarded, too', async () => {
    seed({ ...decidedRanked, score_summary: { decision: { kind: 'awarded' }, walkover: true } });
    await reconcileWinCoins(M);
    expect(paid).toEqual([]);
  });
  test('a played ranked result restored: the winner is paid, as before', async () => {
    seed({ ...decidedRanked, score_summary: {} });
    await reconcileWinCoins(M);
    expect(paid).toEqual([{ userId: PB, coins: 5 }]);
  });
});
