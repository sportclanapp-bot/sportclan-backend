/**
 * E64 final h (audit #2 GAPS 8, decision 45 leftovers): new text names the sides — a match between REGISTERED teams
 * stores no names on its row (they're attached when read), and these lines read "Team A" / "Team B":
 *   the scoring edit log ("Swapnil edited ball 0.1: 1 run → 4 runs, Team A 1/0 → Team A 4/0"), the timeline,
 *   the "The score says Team A won" and "By the DLS target, Team A won" refusals, the tie toss text and the tie's
 *   side names, a line-up refusal, a decision's result. A side with no name at all is "Home team" / "Away team"
 *   (UNNAMED_SIDE), never "Team A". Stored rows are not rewritten.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ME = 'me';
const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000f00a1';
const TA = 'dddddddd-dddd-4ddd-8ddd-0000000f00a1'; const TB = 'dddddddd-dddd-4ddd-8ddd-0000000f00b1';
let db = fakeDb({});
let slug = 'cricket';
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true), canViewMatch: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug, is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/knockout', () => ({ ...jest.requireActual('../utils/knockout'), isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { completeMatch, getTimeline } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { getScoringEditLog } from '../controllers/matchFeatures.controller';
// eslint-disable-next-line import/first
import { setTieToss, getTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { teamSheetProblem } from '../controllers/squads.controller';

const TEAMS = [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }];
const registered = { team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null };
const call = async (fn: (q: any, r: any) => Promise<unknown>, body: object = {}, query: object = {}) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  r.setHeader = jest.fn();
  await fn({ userId: ME, params: { id: M }, body, query, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const row = (extra: object = {}) => ({ id: M, sport_id: 's1', status: 'live', created_by: ME, umpire_id: ME, scorer_id: null, tournament_id: null, is_ranked: false, round: null, group_label: null, next_match_id: null, score_summary: {}, toss_choice: 'bat', format: 'T20', overs: 5, rules: { style: 'limited', overs: 5 }, voided_at: null, winner_team_id: null, scheduled_at: '2026-12-01T09:00:00Z', tie_toss: null, ...registered, ...extra });
beforeEach(() => { slug = 'cricket'; });

test('the scoring edit log: "… Shivajinagar Strikers 1/0 → Shivajinagar Strikers 4/0", not "Team A 1/0 → Team A 4/0"', async () => {
  db = fakeDb({
    matches: [row()], teams: TEAMS, users: [{ id: ME, name: 'Swapnil Iyer' }],
    match_events: [{ id: 'ev1', match_id: M, event_type: 'ball', payload: { team_side: 'A', runs: 4 }, created_at: '2026-12-01T10:00:00Z' }],
    match_event_audit: [{ id: 'au1', match_id: M, action: 'edit', changed_by: ME, created_at: '2026-12-01T10:01:00Z', event_id: 'ev1', old_payload: { team_side: 'A', runs: 1, event_type: 'ball' }, new_payload: { team_side: 'A', runs: 4, event_type: 'ball' }, score_before: { A: { runs: 1, wickets: 0, balls: 1 } }, score_after: { A: { runs: 4, wickets: 0, balls: 1 } } }],
  });
  const r = await call(getScoringEditLog);
  const text = String(r.body?.entries?.[0]?.text);
  expect(text).toMatch(/Shivajinagar Strikers 1\/0 → Shivajinagar Strikers 4\/0/);
  expect(text).not.toMatch(/Team A|Team B/);
});

test('the timeline names the registered teams (a goal for B)', async () => {
  slug = 'football';
  db = fakeDb({ matches: [row({ rules: {} })], teams: TEAMS, match_events: [{ id: 'g1', match_id: M, event_type: 'goal', period: 1, clock_seconds: 60, payload: { team_side: 'B' }, created_at: '2026-12-01T10:00:00Z' }] });
  const r = await call(getTimeline);
  const lines = JSON.stringify(r.body?.commentary ?? r.body);
  expect(lines).toMatch(/Deccan Daredevils/);
  expect(lines).not.toMatch(/Team A|Team B/);
});

test('"The score says <team> won." (a typed cricket score against the wrong winner), not "Team A"', async () => {
  db = fakeDb({ matches: [row({ status: 'scheduled' })], teams: TEAMS, match_events: [], match_participants: [] });
  const r = await call(completeMatch, { winner_side: 'B', winner_team_id: TB, score_summary: { score_only: true, first_batting_side: 'A', A: { runs: 50, wickets: 2, overs: 5 }, B: { runs: 40, wickets: 3, overs: 5 } } });
  expect([r.statusCode, r.body?.code]).toEqual([400, 'SCORE_WINNER_MISMATCH']);
  expect(r.body.error).toBe('The score says Shivajinagar Strikers won.');
});

test('"By the DLS target, <team> won this match.", not "Team A"', async () => {
  const ss = { toss_winner_side: 'A', first_batting_side: 'A', A: { runs: 30, wickets: 0, balls: 30 }, B: { runs: 10, wickets: 0, balls: 18 }, dls_applied: true, dls_target: 20, dls_overs: 3 };
  db = fakeDb({ matches: [row({ score_summary: ss })], teams: TEAMS, match_events: [], match_participants: [] });
  const r = await call(completeMatch, { winner_side: 'B', winner_team_id: TB, unfinished: 'dls' });
  expect([r.statusCode, r.body?.code]).toEqual([400, 'DLS_WINNER_MISMATCH']);
  expect(r.body.error).toBe('By the DLS target, Shivajinagar Strikers won this match.');
});

test('the tie toss text names the registered teams', async () => {
  slug = 'table-tennis';
  db = fakeDb({ matches: [row({ status: 'scheduled', rules: { rubbers: 5 } })], teams: TEAMS, match_participants: [] });
  const r = await call(setTieToss, { how: 'toss', winner: 'B', abc: 'B' });
  expect(r.body?.text).toBe('Deccan Daredevils won the toss and chose A, B · Shivajinagar Strikers is X, Y');
  // the line-up screen's read: the toss line and each side's name (it sent null → the app's "Team A")
  db.t('matches')[0]!.tie_toss = r.body.toss;
  const g = await call(getTieLineup);
  expect(g.body?.toss?.text).toBe('Deccan Daredevils won the toss and chose A, B · Shivajinagar Strikers is X, Y');
  expect([g.body?.sides?.A?.name, g.body?.sides?.B?.name]).toEqual(['Shivajinagar Strikers', 'Deccan Daredevils']);
});

test('a line-up refusal names the registered team (too many starters in a casual match)', async () => {
  db = fakeDb({ teams: TEAMS });
  const incoming = Array.from({ length: 12 }, (_, i) => ({ user_id: `u${i}`, team_side: 'A' as const }));
  const p = await teamSheetProblem({ tournament_id: null, ...registered }, incoming, [], 'football', 11);
  expect(p?.error).toMatch(/Shivajinagar Strikers/);
  expect(p?.error).not.toMatch(/Team A/);
});

test('a side with no name at all: "Home team" / "Away team", never "Team A" / "Team B"; a stored placeholder as stored', async () => {
  db = fakeDb({ teams: [] });
  const twelve = (side: 'A' | 'B') => Array.from({ length: 12 }, (_, i) => ({ user_id: `u${i}`, team_side: side }));
  const none = { tournament_id: null, team_a_id: null, team_b_id: null, team_a_name: null, team_b_name: '  ' };
  expect((await teamSheetProblem(none, twelve('B'), [], 'football', 11))?.error).toMatch(/Away team/);
  expect((await teamSheetProblem(none, twelve('A'), [], 'football', 11))?.error).toMatch(/Home team/);
  // a bracket's TBD stays as stored; an open pickup's "Team A" is its stored name (F-14)
  expect((await teamSheetProblem({ ...none, team_a_name: 'TBD' }, twelve('A'), [], 'football', 11))?.error).toMatch(/TBD/);
});
