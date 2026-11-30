/**
 * E64 final F-36 (Dipak's decision 36 change, 1 Dec 2026): at the venue hub a typed result (`desk: true`) for a
 * tournament fixture where a side is short of players went in silently (the squad add was refused, the result
 * went in without it). Now it is refused with the team and the counts (409 SHORT_SQUAD_CONFIRM) unless the
 * organiser confirms (`confirm_short_squad: true`); confirmed, it goes in and a line is written on the match's log
 * ("Result entered with Lions short of players (4 of 6), confirmed by Priya"). A side's line-up counts first; with
 * none, its squad (the team's members). Anyone else who may complete (an umpire, a scorer) can't confirm.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
let mockOrganiser = true;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), canGiveWalkover: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => mockOrganiser) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football', is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/knockout', () => ({ ...jest.requireActual('../utils/knockout'), isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { completeMatch } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { getScoringEditLog } from '../controllers/matchFeatures.controller';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const ME = id(3); const TA = id(10); const TB = id(11);
const members = (team: string, n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: id(7000 + from + i), team_id: team, user_id: id(from + i), role: i === 0 ? 'captain' : 'player' }));
const lineup = (side: 'A' | 'B', n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: id(8000 + from + i), match_id: M, user_id: id(from + i), team_side: side, role: null }));

const seed = (o: { settings?: object; a?: number; b?: number; parts?: object[]; ranked?: boolean } = {}) => {
  db = fakeDb({
    tournaments: [{ id: T, created_by: ME, parent_id: null, settings: { v: 1, ...(o.settings ?? { minPlayers: 6 }) }, fixtures_generated: true, format: 'league', entry_kind: 'team' }],
    tournament_organisers: [], tournament_squads: [], tournament_hub_leases: [],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [...members(TA, o.a ?? 4, 100), ...members(TB, o.b ?? 6, 200)],
    // L3 FA-N4: a member counts only with a live account (read in chunks), so the members' accounts are here too
    users: [{ id: ME, name: 'Priya', username: 'priya', deleted_at: null }, ...[...members(TA, o.a ?? 4, 100), ...members(TB, o.b ?? 6, 200)].map((m) => ({ id: m.user_id, name: 'Player', deleted_at: null }))],
    match_events: [], match_participants: o.parts ?? [], match_event_audit: [],
    matches: [{ id: M, sport_id: 's-fb', status: 'scheduled', created_by: ME, umpire_id: null, scorer_id: null, tournament_id: T, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, is_ranked: o.ranked ?? true, round: 1, group_label: null, next_match_id: null, score_summary: {}, toss_choice: null, format: null, overs: null, rules: {}, voided_at: null, winner_team_id: null, scheduled_at: null }],
  });
  rpcCalls = [];
  const orig = db.client.rpc;
  (db.client as any).rpc = async (fn: string, args: any) => { rpcCalls.push({ fn, args }); return orig(fn, args); };
};
let rpcCalls: Array<{ fn: string; args: any }> = [];
const finalized = () => rpcCalls.filter((c) => c.fn === 'finalize_match' && c.args?.p_match_id === M).length;
const resp = () => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const call = async (body: object) => {
  const r = resp();
  await completeMatch({ userId: ME, params: { id: M }, body, query: {}, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
/** What the hub sends for a result recorded at the desk (hubSync.sendOne). */
const desk = { desk: true, winner_team_id: TA, idempotent: true };
const logLines = () => db.t('match_event_audit').map((r) => r.new_payload?.text);

beforeEach(() => { mockOrganiser = true; });

test('a desk result with Lions short (4 of 6, no line-up: its squad counts) is refused, naming the team and counts', async () => {
  seed();
  const r = await call(desk);
  expect([r.statusCode, r.body.code]).toEqual([409, 'SHORT_SQUAD_CONFIRM']);
  expect(r.body.error).toBe('Lions has 4 players; this tournament needs 6. To enter the result anyway, the organiser confirms it (in the latest app).');
  expect(r.body.short).toEqual([{ side: 'A', name: 'Lions', count: 4, need: 6 }]);
  expect(r.body.min_players).toBe(6);
  expect(finalized()).toBe(0);
  expect(logLines()).toEqual([]);
});

test('confirmed by the organiser: the result goes in and the match\'s log says so', async () => {
  seed();
  const r = await call({ ...desk, confirm_short_squad: true });
  expect([r.statusCode, r.body.code]).toEqual([200, undefined]);
  expect(finalized()).toBe(1);
  expect(logLines()).toEqual(['Result entered with Lions short of players (4 of 6), confirmed by Priya']);
  const row = db.t('match_event_audit')[0]!;
  expect([row.match_id, row.changed_by, row.event_id]).toEqual([M, ME, null]);
  // the match's scoring log (GET /matches/:id/edit-log) reads the line as written
  const log = resp();
  await getScoringEditLog({ userId: ME, params: { id: M }, query: {}, headers: {} } as any, log);
  expect(log.body.entries.map((e: { text: string }) => e.text)).toEqual(['Result entered with Lions short of players (4 of 6), confirmed by Priya']);
});

test('both sides short: both named', async () => {
  seed({ a: 4, b: 0 });
  const r = await call(desk);
  expect(r.body.error).toBe('Lions has 4 players and Tigers has no players; this tournament needs 6. To enter the result anyway, the organiser confirms it (in the latest app).');
  await call({ ...desk, confirm_short_squad: true });
  expect(logLines()).toEqual(['Result entered with Lions (4 of 6) and Tigers (0 of 6) short of players, confirmed by Priya']);
});

test('only the organiser confirms (an umpire or scorer who may complete is refused)', async () => {
  seed(); mockOrganiser = false;
  const r = await call({ ...desk, confirm_short_squad: true });
  expect([r.statusCode, r.body.code]).toEqual([403, 'SHORT_SQUAD_ORGANISER_ONLY']);
  expect(finalized()).toBe(0);
});

test('a line-up at the fewest counts over a short squad; no rule set; not a desk result — unchanged', async () => {
  seed({ parts: [...lineup('A', 6, 100), ...lineup('B', 6, 200)] });
  expect((await call(desk)).statusCode).toBe(200);
  seed({ settings: {} });
  expect((await call(desk)).statusCode).toBe(200);
  seed({ ranked: false });
  expect((await call({ winner_team_id: TA })).statusCode).toBe(200); // the organiser's own result screen, not the hub (L3 FA-N5: it goes in)
  expect(logLines()).toEqual([]);
});
