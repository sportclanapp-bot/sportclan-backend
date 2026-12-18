/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): ending a match reads its whole line-up (the ranked
 * "a player on each side" check, the cricket all out, who is rated). The fake database answers 1000 rows a request,
 * as PostgREST does; the test puts side B's one player past the 1000th row. The test name carries the read's id
 * (UR-055): its mutant puts that one read back unpaged and the test fails. Its own file: completeMatch needs the
 * lease, sport and bracket helpers mocked (as e64fHubShortSquad does).
 */
import { fakeDb } from './helpers/fakeSupabase';
import { many, uid } from './helpers/unpagedKit';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), canGiveWalkover: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football', is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/knockout', () => ({ ...jest.requireActual('../utils/knockout'), isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { completeMatch } from '../controllers/matches.controller';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const ME = id(3); const TA = id(10); const TB = id(11); const PB = id(12);

test('UR-055 a ranked result goes in when side B\'s one player is past the 1000th line-up row', async () => {
  db = fakeDb({
    tournaments: [{ id: T, created_by: ME, parent_id: null, settings: { v: 1 }, fixtures_generated: true, format: 'league', entry_kind: 'team' }],
    tournament_organisers: [], tournament_squads: [], tournament_hub_leases: [],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [], users: [{ id: ME, name: 'Priya', username: 'priya', deleted_at: null }],
    match_events: [], match_event_audit: [],
    match_participants: [...many(1000, (i) => ({ id: uid('mp', i), match_id: M, user_id: uid('a', i), team_side: 'A', role: null })), { id: 'mp-b', match_id: M, user_id: PB, team_side: 'B', role: null }],
    matches: [{ id: M, sport_id: 's-fb', status: 'live', created_by: ME, umpire_id: null, scorer_id: null, tournament_id: T, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, is_ranked: true, round: 1, group_label: null, next_match_id: null, score_summary: {}, toss_choice: null, format: null, overs: null, rules: {}, voided_at: null, winner_team_id: null, scheduled_at: null }],
  }, { maxRows: 1000 });
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await completeMatch({ userId: ME, params: { id: M }, body: { winner_team_id: TA }, query: {}, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  expect(r.body?.error).toBeUndefined();
  expect(r.statusCode).toBe(200);
});
