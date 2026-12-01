/**
 * E64 final · L3 FB-S3: three completion refusals still read the stored names, which a match between REGISTERED
 * teams doesn't have: "The score says Team B won this match." (a best-of match, a basketball game) and "The series
 * says Team B won it." They name the registered team (read only when refusing); a side with no name at all is
 * "Home team" / "Away team".
 */
import { fakeDb } from './helpers/fakeSupabase';
import { seriesSpec } from '../utils/tieCore';

const ME = 'me';
const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000fb5a3';
const TA = 'dddddddd-dddd-4ddd-8ddd-0000000fb5a1'; const TB = 'dddddddd-dddd-4ddd-8ddd-0000000fb5b1';
let db = fakeDb({});
let slug = 'badminton';
let canonical: Record<string, unknown> = {};
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug, is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/knockout', () => ({ ...jest.requireActual('../utils/knockout'), isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../controllers/scoring.controller', () => ({ ...jest.requireActual('../controllers/scoring.controller'), recomputeSummary: jest.fn(async () => canonical) }));
// eslint-disable-next-line import/first
import { completeMatch } from '../controllers/matches.controller';

const TEAMS = [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }];
const row = (extra: object = {}) => ({ id: M, sport_id: 's1', status: 'live', created_by: ME, umpire_id: ME, scorer_id: null, tournament_id: null, is_ranked: false, round: null, group_label: null, next_match_id: null, score_summary: {}, toss_choice: null, format: 'bo3', overs: null, rules: {}, voided_at: null, winner_team_id: null, scheduled_at: '2026-12-01T09:00:00Z', team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, ...extra });
const call = async (body: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  r.setHeader = jest.fn();
  await completeMatch({ userId: ME, params: { id: M }, body, query: {}, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};

test('a best-of match B won 2–0, ended for A: "The score says Deccan Daredevils won this match."', async () => {
  slug = 'badminton'; canonical = { A: { score: 0, sets: [10, 12] }, B: { score: 2, sets: [21, 21] } };
  db = fakeDb({ matches: [row()], teams: TEAMS, match_events: [], match_participants: [] });
  const r = await call({ winner_side: 'A', winner_team_id: TA });
  expect([r.statusCode, r.body?.code]).toEqual([409, 'WINNER_NOT_LEADER']);
  expect(r.body.error).toBe('The score says Deccan Daredevils won this match.');
});

test('a basketball game B leads 70–60, ended for A: names Deccan Daredevils', async () => {
  slug = 'basketball'; canonical = { A: { score: 60, points: 60 }, B: { score: 70, points: 70 }, periods: [{ A: 60, B: 70 }] };
  db = fakeDb({ matches: [row({ format: null })], teams: TEAMS, match_events: [], match_participants: [] });
  const r = await call({ winner_side: 'A', winner_team_id: TA });
  expect([r.statusCode, r.body?.code]).toEqual([409, 'WINNER_NOT_LEADER']);
  expect(r.body.error).toBe('The score says Deccan Daredevils won this match.');
});

test('a series B won, ended for A: "The series says Deccan Daredevils won it."', async () => {
  slug = 'cricket'; canonical = { tie: { settled: 'B', decided: 'B', rubbersA: 0, rubbersB: 2 } };
  db = fakeDb({ matches: [row({ format: 'T1', overs: 1, rules: { v: 1, style: 'limited', overs: 1, tie: seriesSpec(3) } })], teams: TEAMS, match_events: [], match_participants: [] });
  const r = await call({ winner_side: 'A', winner_team_id: TA });
  expect([r.statusCode, r.body?.code]).toEqual([409, 'WINNER_NOT_LEADER']);
  expect(r.body.error).toBe('The series says Deccan Daredevils won it.');
});

test('a side with no name at all: "Away team", not "Team B"', async () => {
  slug = 'badminton'; canonical = { A: { score: 0, sets: [10, 12] }, B: { score: 2, sets: [21, 21] } };
  db = fakeDb({ matches: [row({ team_a_id: null, team_b_id: null })], teams: [], match_events: [], match_participants: [] });
  const r = await call({ winner_side: 'A' });
  expect(r.body?.error).toBe('The score says Away team won this match.');
});
