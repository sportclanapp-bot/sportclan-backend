/**
 * E64 decisions D-24 (G2-003, Dipak 30 Nov 2026): the tournament's walkover rule is ENFORCED by the server.
 *  - a line-up below settings.minPlayers is refused (409 TOO_FEW_PLAYERS, the team named);
 *  - a "late, past the grace time" walkover is refused before the start time + settings.graceMinutes
 *    (409 WALKOVER_TOO_EARLY, with the time it opens) and given after it; other reasons aren't timed.
 * (The pair tests saw a 5-player line-up saved with a minimum of 6, and a "late" walkover days before the start.)
 */
import fs from 'fs';
import path from 'path';
import { fakeDb } from './helpers/fakeSupabase';
import { otherRepoPath, testWithOtherRepo } from './helpers/otherRepo';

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
// eslint-disable-next-line import/first
import * as Squads from '../controllers/squads.controller';
// typed loosely: the 6th argument (the stored line-up) is new (L3 DA S2), so this file also compiles against the code before
const teamSheetProblem = Squads.teamSheetProblem as unknown as (...a: unknown[]) => Promise<{ error: string; code: string } | null>;
// eslint-disable-next-line import/first
import { isLateWalkover, lateWalkoverRefusal, shortLineupRefusal } from '../utils/walkoverRules';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const TA = id(10); const TB = id(11); const ME = id(3);
const players = (side: 'A' | 'B', n: number, from = 100) => Array.from({ length: n }, (_, i) => ({ user_id: id(from + i), team_side: side }));

describe('the rule (shared words)', () => {
  test('a late walkover opens at start + grace; before it, the time is named (IST)', () => {
    const start = '2026-12-05T04:30:00.000Z'; // 10:00 am IST
    expect(lateWalkoverRefusal(start, 15, new Date('2026-12-05T04:40:00.000Z'))).toBe('Too early for a late walkover: the grace time runs until Sat, 5 Dec · 10:15 am (start 10:00 am + 15 min). Give it after that, or pick another reason.');
    expect(lateWalkoverRefusal(start, 15, new Date('2026-12-05T04:45:00.000Z'))).toBeNull();
    expect(lateWalkoverRefusal(start, null, new Date('2026-12-05T04:29:00.000Z'))).toBe('Too early for a late walkover: the match starts at Sat, 5 Dec · 10:00 am. Give it after that, or pick another reason.');
    expect(lateWalkoverRefusal(null, 15, new Date())).toBeNull(); // no start time to go by
  });
  test('late = the code, or an older app\'s words', () => {
    expect(isLateWalkover('late', null)).toBe(true);
    expect(isLateWalkover(undefined, 'Kharadi Knights wasn’t ready by the grace time')).toBe(true);
    expect(isLateWalkover(undefined, 'Kharadi Knights didn’t turn up')).toBe(false);
  });
  test('a short line-up', () => {
    expect(shortLineupRefusal('Lions', 5, 6)).toBe('Lions has 5 players in the line-up — this tournament needs at least 6 a side. Add players before saving.');
    expect(shortLineupRefusal('Lions', 6, 6)).toBeNull();
    expect(shortLineupRefusal('Lions', 0, 6)).toBeNull(); // no line-up yet
    expect(shortLineupRefusal('Lions', 3, null)).toBeNull(); // no rule set
  });
  testWithOtherRepo('the app has the same file', () => {
    expect(fs.readFileSync(path.join(__dirname, '../utils/walkoverRules.ts'), 'utf8')).toBe(fs.readFileSync(otherRepoPath('src/utils/walkoverRules.ts')!, 'utf8'));
  });
});

const tdb = (settings: object, matchExtra: object = {}) => fakeDb({
  tournaments: [{ id: T, created_by: ME, parent_id: null, settings: { v: 1, ...settings }, fixtures_generated: true, format: 'league', entry_kind: 'team' }],
  tournament_organisers: [], tournament_squads: [], tournament_hub_leases: [],
  teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
  users: [], match_events: [], match_participants: [],
  matches: [{ id: M, sport_id: 's-fb', status: 'scheduled', created_by: ME, umpire_id: null, scorer_id: null, tournament_id: T, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, is_ranked: true, round: 1, group_label: null, next_match_id: null, score_summary: {}, toss_choice: null, format: null, overs: null, rules: {}, voided_at: null, winner_team_id: null, scheduled_at: new Date(Date.now() + 3600e3).toISOString(), ...matchExtra }],
});
/** completeMatch writes the result through the finalize_match RPC (the fake applies none): the calls made. */
let rpcCalls: Array<{ fn: string; args: any }> = [];
const watchRpc = () => { rpcCalls = []; const orig = db.client.rpc; (db.client as any).rpc = async (fn: string, args: any) => { rpcCalls.push({ fn, args }); return orig(fn, args); }; };
const finalized = () => rpcCalls.filter((c) => c.fn === 'finalize_match' && c.args?.p_match_id === M).length;
const fixture = { tournament_id: T, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null };

describe('a line-up below the fewest players is refused', () => {
  test('5 for Lions with a minimum of 6 → TOO_FEW_PLAYERS, the team named; 6 is fine', async () => {
    db = tdb({ minPlayers: 6 });
    expect(await teamSheetProblem(fixture, players('A', 5) as never, [], 'football', null)).toEqual({ error: 'Lions has 5 players in the line-up — this tournament needs at least 6 a side. Add players before saving.', code: 'TOO_FEW_PLAYERS' });
    expect(await teamSheetProblem(fixture, players('A', 6) as never, [], 'football', null)).toBeNull();
  });
  test('the stored line-up counts: adding 1 to 5 makes 6 (fine); subs don\'t count; the other side unchecked until it has players', async () => {
    db = tdb({ minPlayers: 6 });
    expect(await teamSheetProblem(fixture, [{ user_id: id(200), team_side: 'B' }] as never, players('B', 5, 300) as never, 'football', null)).toBeNull();
    const withSubs = [...players('A', 4), { user_id: id(150), team_side: 'A', role: 'sub' }, { user_id: id(151), team_side: 'A', role: 'sub' }];
    expect((await teamSheetProblem(fixture, withSubs as never, [], 'football', null))?.code).toBe('TOO_FEW_PLAYERS');
  });
  // L3 review DA S2: only the sides a save changes are judged, and an add to a line-up already stored goes through.
  test('a side the save doesn\'t change isn\'t judged (B stored short at 4, A saved at 6)', async () => {
    db = tdb({ minPlayers: 6 });
    const stored = [...players('A', 6), ...players('B', 4, 300)];
    expect(await teamSheetProblem(fixture, stored as never, stored as never, 'football', null, stored as never)).toBeNull();
  });
  test('an add to a stored short line-up goes through (5 → 6 with a minimum of 7: a late player)', async () => {
    db = tdb({ minPlayers: 7 });
    const stored = players('A', 5);
    expect(await teamSheetProblem(fixture, [{ user_id: id(160), team_side: 'A' }] as never, stored as never, 'football', null, stored as never)).toBeNull();
  });
  test('taking one out of 6 (minimum 6) is refused; swapping one for another at 5 is refused', async () => {
    db = tdb({ minPlayers: 6 });
    const stored = players('A', 6);
    const five = stored.slice(0, 5);
    expect((await teamSheetProblem(fixture, five as never, five as never, 'football', null, stored as never))?.code).toBe('TOO_FEW_PLAYERS');
    const storedFive = players('A', 5);
    const swapped = [...storedFive.slice(0, 4), { user_id: id(170), team_side: 'A' }];
    expect((await teamSheetProblem(fixture, swapped as never, storedFive.slice(0, 4) as never, 'football', null, storedFive as never))?.code).toBe('TOO_FEW_PLAYERS');
  });
  test('no minimum set: unchanged', async () => {
    db = tdb({});
    expect(await teamSheetProblem(fixture, players('A', 2) as never, [], 'football', null)).toBeNull();
  });
});

const call = async (body: object) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await completeMatch({ userId: ME, params: { id: M }, body, query: {}, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const late = { walkover: true, winner_team_id: TA, winner_side: 'A', walkover_reason: 'Tigers wasn’t ready by the grace time', walkover_reason_code: 'late' };

describe('a late walkover before start + grace is refused', () => {
  test('an hour before the start (grace 15): 409 WALKOVER_TOO_EARLY, nothing written', async () => {
    db = tdb({ graceMinutes: 15 }); watchRpc();
    const r = await call(late);
    expect([r.statusCode, r.body.code]).toEqual([409, 'WALKOVER_TOO_EARLY']);
    expect(finalized()).toBe(0);
    expect(r.body.error).toMatch(/^Too early for a late walkover: the grace time runs until .* \(start .* \+ 15 min\)\./);
  });
  test('an older app (the words, no code) is refused the same way', async () => {
    db = tdb({ graceMinutes: 15 });
    const { walkover_reason_code: _c, ...old } = late;
    expect((await call(old)).body.code).toBe('WALKOVER_TOO_EARLY');
  });
  test('10 minutes after the start with 15 min grace: still refused; 20 minutes after: given', async () => {
    db = tdb({ graceMinutes: 15 }, { scheduled_at: new Date(Date.now() - 10 * 60e3).toISOString() });
    expect((await call(late)).body.code).toBe('WALKOVER_TOO_EARLY');
    db = tdb({ graceMinutes: 15 }, { scheduled_at: new Date(Date.now() - 20 * 60e3).toISOString() }); watchRpc();
    const r = await call(late);
    expect([r.statusCode, r.body?.code]).toEqual([200, undefined]);
    expect(finalized()).toBe(1);
  });
  test('another reason (didn\'t turn up) isn\'t timed', async () => {
    db = tdb({ graceMinutes: 15 }); watchRpc();
    const r = await call({ ...late, walkover_reason: 'Tigers didn’t turn up', walkover_reason_code: 'no_show' });
    expect([r.statusCode, r.body?.code]).toEqual([200, undefined]);
    expect(finalized()).toBe(1);
  });
});
