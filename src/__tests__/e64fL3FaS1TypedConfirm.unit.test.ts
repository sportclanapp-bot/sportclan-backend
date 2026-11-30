/**
 * E64 final L3 FA-S1 (lead's choice, 1 Dec 2026): the decision-36 rule for every typed result. A newer app's typed
 * result (Match detail's "Enter the score", the typed-score endpoint) asks for it with check_short_squad: a side short
 * of players → 409 SHORT_SQUAD_CONFIRM with the counts, until the organiser confirms (confirm_short_squad); the
 * completion logs it on the match. Without the flag (an older app, another caller) both go in as before.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), canGiveWalkover: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/knockout', () => ({ ...jest.requireActual('../utils/knockout'), isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { completeMatch } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { typedScore } from '../controllers/scoring.controller';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const ME = id(3); const TA = id(10); const TB = id(11);
const members = (team: string, n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: id(7000 + from + i), team_id: team, user_id: id(from + i), role: 'player' }));
const users = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: id(from + i), name: `P${from + i}`, deleted_at: null }));
const seed = () => {
  db = fakeDb({
    tournaments: [{ id: T, created_by: ME, parent_id: null, settings: { v: 1, minPlayers: 6 }, fixtures_generated: true, format: 'league', entry_kind: 'team' }],
    tournament_organisers: [], tournament_squads: [], tournament_hub_leases: [],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [...members(TA, 4, 100), ...members(TB, 6, 200)],
    users: [{ id: ME, name: 'Priya', username: 'priya', deleted_at: null }, ...users(4, 100), ...users(6, 200)],
    match_events: [], match_participants: [], match_event_audit: [],
    matches: [{ id: M, sport_id: 's-bd', status: 'scheduled', created_by: ME, umpire_id: null, scorer_id: null, tournament_id: T, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, is_ranked: false, round: 1, group_label: null, next_match_id: null, score_summary: {}, toss_choice: null, format: null, overs: null, rules: {}, voided_at: null, winner_team_id: null, scheduled_at: null, created_at: new Date(Date.now() - 3600e3).toISOString() }],
  });
};
const resp = () => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const req = (body: object) => ({ userId: ME, params: { id: M }, body, query: {}, headers: { 'x-device-id': 'dev-1' }, get: () => 'dev-1', header: () => 'dev-1' }) as any;
const complete = async (body: object) => { const r = resp(); await completeMatch(req(body), r); return r; };
const typed = async (body: object) => { const r = resp(); await typedScore(req(body), r); return r; };
const logLines = () => db.t('match_event_audit').map((r) => r.new_payload?.text);
const WORDS = 'Lions has 4 players; this tournament needs 6. To enter the result anyway, the organiser confirms it (in the latest app).';
const sets = { sets: [{ a: 15, b: 10 }, { a: 15, b: 12 }] };

test('a typed completion asking for the rule: refused with the counts, then confirmed and logged', async () => {
  seed();
  const r = await complete({ winner_team_id: TA, check_short_squad: true });
  expect([r.statusCode, r.body.code, r.body.error]).toEqual([409, 'SHORT_SQUAD_CONFIRM', WORDS]);
  expect(logLines()).toEqual([]);
  const ok = await complete({ winner_team_id: TA, check_short_squad: true, confirm_short_squad: true });
  expect([ok.statusCode, ok.body.code]).toEqual([200, undefined]);
  expect(logLines()).toEqual(['Result entered with Lions short of players (4 of 6), confirmed by Priya']);
});

test('the typed-score endpoint asking for the rule is refused the same way (nothing written), then goes in confirmed', async () => {
  seed();
  const r = await typed({ ...sets, check_short_squad: true });
  expect([r.statusCode, r.body.code, r.body.error]).toEqual([409, 'SHORT_SQUAD_CONFIRM', WORDS]);
  expect(db.t('match_events')).toHaveLength(0);
  expect(db.t('matches')[0]!.status).toBe('scheduled');
  expect((await typed({ ...sets, check_short_squad: true, confirm_short_squad: true })).statusCode).toBe(200);
  expect(db.t('match_events').length).toBeGreaterThan(0);
});

test('without the flag (an older app, another caller): both go in as before, nothing logged', async () => {
  seed();
  expect((await typed(sets)).statusCode).toBe(200);
  seed();
  expect((await complete({ winner_team_id: TA })).statusCode).toBe(200);
  expect(logLines()).toEqual([]);
});
