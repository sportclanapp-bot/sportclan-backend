/**
 * E64 decisions D-29.2 (L3 G7 F-023-2): a result the organiser decides (result stands / awarded) reached the
 * line-ups and match followers only — tournament and team followers heard nothing, though a walkover given
 * through /complete does reach them. They're told now, once each, with the Matches switch and a muted team
 * minded as a result's are. A replay isn't a result: followers aren't told it.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `e64d2920-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const M = id(10); const TA = id(20); const TB = id(21);
const TFAN = id(30); const TEAMFAN = id(31); const PLAYER = id(32); const QUIET = id(33); const MUTER = id(34); const BOTH = id(35);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/expoPush', () => ({ sendPushToTokens: jest.fn(async () => undefined) }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'football' })), normSportSlug: (s: string) => s }));
jest.mock('../utils/knockout', () => ({ isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../controllers/tournaments.controller', () => ({ advanceTournamentWinner: jest.fn(async () => undefined), tournamentSettingsOf: jest.fn(async () => ({})) }));
jest.mock('../utils/hubReadOnly', () => ({ hubRefusal: jest.fn(async () => null) }));
jest.mock('../utils/sports', () => ({ isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/tournamentAuth', () => ({ isTournamentOrganiser: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';

const run = async (body: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await decideMatch({ userId: ORG, params: { id: M }, body, query: {} } as any, r);
  return r;
};
const base = { id: M, sport_id: 'sp', tournament_id: T, created_by: ORG, status: 'abandoned', round: 1, group_label: 'A', next_match_id: null, team_a_id: TA, team_b_id: TB, team_a_name: 'Lions', team_b_name: 'Tigers', format: 'league', score_summary: { A: { score: 2 }, B: { score: 1 } } };
const fol = (n: number, k: 't' | 'team', target: string, user: string) => (k === 't' ? { id: `tf${n}`, tournament_id: target, user_id: user, unfollowed_at: null } : { id: `mf${n}`, team_id: target, user_id: user, unfollowed_at: null });
beforeEach(() => {
  db = fakeDb({
    matches: [{ ...base }],
    tournaments: [{ id: T, name: 'Pune Cup', created_by: ORG, parent_id: null }],
    teams: [{ id: TA, name: 'Lions', is_public: true }, { id: TB, name: 'Tigers', is_public: true }],
    team_members: [{ id: 'm1', team_id: TA, user_id: PLAYER }],
    match_participants: [{ match_id: M, user_id: PLAYER, team_side: 'A' }],
    match_followers: [],
    tournament_followers: [fol(1, 't', T, TFAN), fol(2, 't', T, QUIET), fol(3, 't', T, BOTH), fol(4, 't', T, PLAYER)],
    team_followers: [fol(5, 'team', TB, TEAMFAN), fol(6, 'team', TA, MUTER), fol(7, 'team', TA, BOTH)],
    users: [ORG, TFAN, TEAMFAN, PLAYER, QUIET, MUTER, BOTH].map((u) => ({ id: u, deleted_at: null, notification_preferences: u === QUIET ? { matches: false } : u === MUTER ? { muted_teams: [TA] } : {} })),
    user_blocks: [], notifications: [], push_tokens: [],
  });
});
const decided = () => db.t('notifications').filter((n) => n.type === 'match_decided');

test.each([
  ['stands', { decision: 'stands', reason: 'Rain' }],
  ['awarded', { decision: 'awarded', reason: 'No-show', winner_side: 'A' }],
])('%s: tournament and team followers are told, once each', async (_k, body) => {
  const r = await run(body);
  expect(r.statusCode).toBe(200);
  const to = decided().map((n) => n.user_id);
  expect(to).toEqual(expect.arrayContaining([TFAN, TEAMFAN, BOTH, PLAYER]));
  expect(new Set(to).size).toBe(to.length); // nobody twice (BOTH follows the cup and a team; PLAYER plays and follows)
});
test('the Matches switch and a muted team keep a follower\'s copy away', async () => {
  await run({ decision: 'stands', reason: 'Rain' });
  const to = decided().map((n) => n.user_id);
  expect(to).not.toContain(QUIET);
  expect(to).not.toContain(MUTER);
  expect(to).not.toContain(ORG); // the organiser who decided it
});
test('a replay is not a result: followers aren\'t told', async () => {
  await run({ decision: 'replay', reason: 'Rain' });
  const to = decided().map((n) => n.user_id);
  expect(to).not.toContain(TFAN);
  expect(to).not.toContain(TEAMFAN);
});
