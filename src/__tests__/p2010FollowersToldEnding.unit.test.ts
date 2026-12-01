/**
 * P2-010 (E64 Phase 2 pair tests, match rows 10, 12, 16, 24, 27, 31, 34, 38, 41, 44, 56, 63, 77): a person
 * who follows a match hears how it ended when it's completed (W-5), but not when it's abandoned or
 * decided (result stands / awarded / replay) — those told only the line-ups and team members.
 * (The abandon half is in phase4K2Matches: "P2-010: abandon → its followers are told too (once each, never me)".)
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `ffffffff-ffff-4fff-8fff-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const M = id(10); const TA = id(20); const TB = id(21); const FAN = id(30); const PLAYER = id(31);
const base = { id: M, sport_id: 'sp', tournament_id: T, created_by: ORG, status: 'abandoned', round: 1, group_label: 'A', next_match_id: null, team_a_id: TA, team_b_id: TB, team_a_name: 'Lions', team_b_name: 'Tigers', format: 'league', score_summary: { A: { score: 2 }, B: { score: 1 } } };
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'football' })), normSportSlug: (s: string) => s }));
jest.mock('../utils/knockout', () => ({ isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../controllers/tournaments.controller', () => ({ advanceTournamentWinner: jest.fn(async () => undefined), tournamentSettingsOf: jest.fn(async () => ({})) }));
const told: Array<{ ids: string[]; type: string }> = [];
jest.mock('../utils/notify', () => ({
  notifyUsers: jest.fn(async (ids: string[], n: { type: string }) => { told.push({ ids, type: n.type }); }),
  matchAudienceIds: jest.fn(async () => [PLAYER]),
  matchFollowerIds: jest.fn(async () => [FAN, PLAYER]),
}));

// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';

const run = async (body: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await decideMatch({ userId: ORG, params: { id: M }, body, query: {} } as any, r);
  return r;
};
beforeEach(() => { told.length = 0; db = fakeDb({ matches: [{ ...base }], tournaments: [{ id: T, created_by: ORG, parent_id: null }], tournament_organisers: [] }); });

test.each([
  ['stands', { decision: 'stands', reason: 'Rain' }],
  ['awarded', { decision: 'awarded', reason: 'Rain', winner_side: 'A' }],
  ['replay', { decision: 'replay', reason: 'Rain' }],
])('decide (%s): the follower is told too, once each', async (_k, body) => {
  const r = await run(body);
  expect(r.statusCode).toBe(200);
  // E64 gaps G-07 (audit 3.2): every send, not just the first — one notice, each person once.
  const all = told.filter((t) => t.type === 'match_decided');
  expect(all).toHaveLength(1);
  expect([...all[0]!.ids].sort()).toEqual([FAN, PLAYER].sort());
  expect(new Set(all[0]!.ids).size).toBe(all[0]!.ids.length);
});
