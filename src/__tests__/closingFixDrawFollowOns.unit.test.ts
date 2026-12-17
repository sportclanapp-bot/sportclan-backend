/**
 * Closing check B1, swept by class (18 Dec 2026) · every follow-on write of a draw asked for (generateFixtures) after its
 * claim — the draw's status, the seeds, a ladder's order, the boxes' round, a Swiss's round 1 (paired, or waiting on the
 * desk), the groups' labels, a seed straight into the knockout — is checked: one that fails takes the draw back (nothing
 * kept, 503 DRAW_NOT_SAVED, "Try again") and the retry draws it whole. The claim's own put-back failing is said
 * (`partial: true`, "Make the draw again"), never "nothing changed". Harness from boardAudit2D2DrawAllOrNothing.
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
type Q = { cols: string | null; set?: any };
let hook: ((t: string, op: Op, q: Q) => { message: string } | null) | null = null;
let db = fakeDb();
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => { hook = null; return fakeDb(seed, { jsonPaths: true, postgrestArrays: true, fail: (t, op, q) => hook?.(t, op, q) ?? null }); };
let mockSlug = 'chess';
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), swissDeskPeople: jest.fn(async () => []), tournamentOrganiserIds: jest.fn(async () => ['org']) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => mockSlug) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { generateFixtures } from '../controllers/tournaments.controller';

const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
beforeEach(() => { hook = null; mockSlug = 'chess'; jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

const G = '11111111-1111-4111-8111-111111111111';
const seed = (format: string, n: number, settings: Record<string, unknown> | null, more: Record<string, unknown> = {}) => mkDb({
  tournaments: [{ id: G, name: 'Cup', format, sport_id: 's', created_by: 'org', status: 'upcoming', fixtures_generated: false, is_parent: false, parent_id: null, entry_kind: 'team', settings, match_rules: null,
    start_date: '2027-01-10', end_date: '2027-01-30', daily_start_time: '09:00', daily_end_time: '21:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 4, ground_names: null, venue: null, city_id: null,
    num_groups: 2, group_size: 4, qualifiers_per_group: 2, updated_at: new Date().toISOString(), ...more }],
  tournament_entries: Array.from({ length: n }, (_, i) => `T${i + 1}`).map((t, i) => ({ id: `e${t}`, tournament_id: G, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', group_label: null, club: null, team: { id: t, name: t } })),
  teams: Array.from({ length: n }, (_, i) => ({ id: `T${i + 1}`, name: `T${i + 1}` })),
  matches: [], tournament_days: [], team_members: [], tournament_organisers: [], tournament_changes: [], swiss_bye_requests: [],
});
const generate = async (body: Record<string, unknown> = {}) => { const r = res(); await generateFixtures({ userId: 'org', params: { id: G }, body, query: {} } as any, r); await new Promise((x) => setTimeout(x, 0)); return r; };
const tour = () => db.t('tournaments')[0]!;

const isStatus = (t: string, op: Op, q: Q) => t === 'tournaments' && op === 'update' && !!q.set && 'status' in q.set && !('fixtures_generated' in q.set) && !('settings' in q.set);
const isSettings = (t: string, op: Op, q: Q) => t === 'tournaments' && op === 'update' && !!q.set && 'settings' in q.set;
const isSeed = (t: string, op: Op, q: Q) => t === 'tournament_entries' && op === 'update' && typeof q.set?.seed === 'number';
const isGroup = (t: string, op: Op, q: Q) => t === 'tournament_entries' && op === 'update' && !!q.set && 'group_label' in q.set && typeof q.set.group_label === 'string';
const isDirect = (t: string, op: Op, q: Q) => t === 'tournament_entries' && op === 'update' && !!q.set && 'group_label' in q.set && q.set.group_label === null && !('seed' in q.set);

const CASES: Array<[string, () => ReturnType<typeof mkDb>, (t: string, op: Op, q: Q) => boolean, Record<string, unknown>?]> = [
  ['knockout · the draw’s status', () => seed('knockout', 5, { v: 1 }), isStatus],
  ['knockout drawn at random · a seed', () => seed('knockout', 4, { v: 1, seeding: 'random' }), isSeed],
  ['ladder · a place', () => seed('ladder', 5, { v: 1 }), isSeed],
  ['ladder · its status', () => seed('ladder', 5, { v: 1 }), isStatus],
  ['box · the boxes’ round', () => seed('box', 8, { v: 1, box: { size: 4 } }), isSettings],
  ['Swiss · round 1 marked paired', () => seed('swiss', 6, { v: 1, swiss: { rounds: 3 } }), isSettings],
  ['Swiss checked first · round 1 waiting on the desk', () => seed('swiss', 6, { v: 1, swiss: { rounds: 3, check: true } }), isSettings],
  ['round robin · its status', () => seed('round_robin', 4, { v: 1 }), isStatus],
  ['league · its status', () => seed('league', 4, { v: 1 }), isStatus],
  ['groups → knockout · a team’s group', () => seed('groups_knockout', 8, null), isGroup],
  ['groups → knockout · its status', () => seed('groups_knockout', 8, null), isStatus],
];

describe.each(CASES)('%s', (_name, mk, pick) => {
  test('control → drawn', async () => {
    db = mk();
    const r = await generate();
    expect(r.statusCode).toBe(200);
    expect(tour().fixtures_generated).toBe(true);
  });
  test('that write fails → 503 DRAW_NOT_SAVED, nothing kept (no games, the claim given back); the retry draws it whole', async () => {
    db = mk();
    let n = 0;
    hook = (t, op, q) => (pick(t, op, q) && ++n === 1 ? { message: 'write failed' } : null);
    const r = await generate();
    expect(n).toBeGreaterThan(0); // reached
    hook = null;
    expect([r.statusCode, r.body.code, r.body.partial ?? null]).toEqual([503, 'DRAW_NOT_SAVED', null]);
    expect(r.body.error).toBe('The draw wasn’t saved, so nothing changed. Try again.');
    expect(db.t('matches')).toEqual([]);
    expect(tour().fixtures_generated).toBe(false);
    const again = await generate();
    expect(again.statusCode).toBe(200);
    expect(tour().fixtures_generated).toBe(true);
  });
});

test('groups → knockout with a seed straight into the knockout · that seed’s write fails → 503, nothing kept', async () => {
  const mk = () => seed('groups_knockout', 10, { v: 1, directSeeds: 2 }, { num_groups: 2, group_size: 4 });
  db = mk();
  expect((await generate()).statusCode).toBe(200); // control: drawn with the 2 seeds straight through
  db = mk();
  let n = 0;
  hook = (t, op, q) => (isDirect(t, op, q) && ++n === 1 ? { message: 'write failed' } : null);
  const r = await generate();
  hook = null;
  expect(n).toBe(1);
  expect([r.statusCode, r.body.code]).toEqual([503, 'DRAW_NOT_SAVED']);
  expect(db.t('matches')).toEqual([]);
  expect((await generate()).statusCode).toBe(200);
});

describe('the claim’s put-back (releaseFixtureClaim) checked', () => {
  test('the games aren’t saved and the claim can’t be given back → partial, "Make the draw again"', async () => {
    db = seed('knockout', 4, { v: 1 });
    hook = (t, op, q) => ((t === 'matches' && op === 'insert') || (t === 'tournaments' && op === 'update' && q.set?.fixtures_generated === false) ? { message: 'write failed' } : null);
    const r = await generate();
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'DRAW_NOT_SAVED', true]);
    expect(r.body.error).toContain('Make the draw again');
  });
  test('a random draw’s seeds can’t be taken back → partial', async () => {
    db = seed('knockout', 4, { v: 1, seeding: 'random' });
    hook = (t, op, q) => ((t === 'matches' && op === 'insert') || (t === 'tournament_entries' && op === 'update' && q.set && 'seed' in q.set && q.set.seed === null) ? { message: 'write failed' } : null);
    const r = await generate();
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'DRAW_NOT_SAVED', true]);
  });
  test('control: the games aren’t saved, the claim given back → not partial, the retry draws', async () => {
    db = seed('knockout', 4, { v: 1 });
    hook = (t, op) => (t === 'matches' && op === 'insert' ? { message: 'write failed' } : null);
    const r = await generate();
    hook = null;
    expect([r.statusCode, r.body.code, r.body.partial ?? null]).toEqual([503, 'DRAW_NOT_SAVED', null]);
    expect((await generate()).statusCode).toBe(200);
  });
});

/* ---- a box league's next round: its boxes are part of it ---- */
// eslint-disable-next-line import/first, import/order
import { nextBoxRound } from '../controllers/tournaments.controller';
describe('a box league’s next round', () => {
  const g = (k: string, box: string, a: string, b: string, w: string) => ({ id: k, tournament_id: 'B', round: 1, group_label: box, team_a_id: a, team_b_id: b, winner_team_id: w,
    status: 'completed', voided_at: null, score_summary: { team_a_score: w === a ? 2 : 0, team_b_score: w === b ? 2 : 0 }, overs: null });
  const ALL = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
  const boxSeed = () => mkDb({
    tournaments: [{ id: 'B', name: 'Box', format: 'box', status: 'live', fixtures_generated: true, created_by: 'org', sport_id: 's', settings: { v: 1, box: { round: 1, up: 1, down: 1, size: 3 } }, tiebreaker_rules: [], entry_kind: 'singles', start_date: '2027-01-10' }],
    sports: [{ id: 's', slug: 'badminton' }], tournament_organisers: [], tournament_changes: [], team_members: [],
    tournament_entries: ALL.map((t, i) => ({ id: `e${t}`, tournament_id: 'B', team_id: t, group_label: i < 3 ? '1' : '2', seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', team: { name: t } })),
    teams: ALL.map((id) => ({ id, name: id })),
    matches: [g('m1', '1', 'S1', 'S2', 'S1'), g('m2', '1', 'S1', 'S3', 'S1'), g('m3', '1', 'S2', 'S3', 'S2'), g('m4', '2', 'S4', 'S5', 'S4'), g('m5', '2', 'S4', 'S6', 'S4'), g('m6', '2', 'S5', 'S6', 'S5')],
  });
  const places = () => db.t('tournament_entries').map((e) => [e.team_id, e.group_label, e.seed]);
  const next = async () => { const r = res(); await nextBoxRound({ userId: 'org', params: { id: 'B' }, body: {}, query: {} } as any, r); return r; };
  const boxWrite = (t: string, op: Op, q: Q) => t === 'tournament_entries' && op === 'update' && typeof q.set?.group_label === 'string' && typeof q.set?.seed === 'number';
  test('control → round 2 started, S3 down, S4 up', async () => {
    db = boxSeed();
    const r = await next();
    expect(r.statusCode).toBe(200);
    expect(db.t('tournaments')[0]!.settings.box.round).toBe(2);
  });
  test('a box place not saved (the 4th) → 503 ROUND_NOT_SAVED: round 2’s games out, every box and place as it was, round 1; the retry starts it', async () => {
    db = boxSeed();
    const before = places();
    let n = 0;
    hook = (t, op, q) => (boxWrite(t, op, q) && ++n === 4 ? { message: 'write failed' } : null);
    const r = await next();
    hook = null;
    expect([r.statusCode, r.body.code, r.body.partial ?? null]).toEqual([503, 'ROUND_NOT_SAVED', null]);
    expect(r.body.error).toBe('Round 2 couldn’t be started — its matches weren’t saved. Try again.');
    expect(places()).toEqual(before);
    expect(db.t('matches').filter((m) => m.round === 2)).toEqual([]);
    expect(db.t('tournaments')[0]!.settings.box.round).toBe(1);
    expect((await next()).statusCode).toBe(200);
  });
  test('…and a place can’t be put back → partial, "Check the boxes"', async () => {
    db = boxSeed();
    let n = 0;
    hook = (t, op, q) => ((boxWrite(t, op, q) && ++n === 4) || (t === 'tournament_entries' && op === 'update' && q.set?.group_label === '1' && q.set?.seed === 3 && n >= 4) ? { message: 'write failed' } : null);
    const r = await next();
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'ROUND_NOT_SAVED', true]);
    expect(r.body.error).toContain('Check the boxes');
  });
  test('the games not saved and the round can’t be put back → partial, "within the hour"', async () => {
    db = boxSeed();
    let w = 0;
    hook = (t, op) => ((t === 'matches' && op === 'insert') || (t === 'tournaments' && op === 'update' && ++w === 2) ? { message: 'write failed' } : null);
    const r = await next();
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'ROUND_NOT_SAVED', true]);
    expect(r.body.error).toContain('within the hour');
  });
});

// writeSettings answers ok:false (not a throw) when the tournament is gone: a box / Swiss draw whose settings write finds
// no tournament is never "drawn" (mutants F-C-box / -drafted / -paired)
describe.each([
  ['box', () => seed('box', 8, { v: 1, box: { size: 4 } })],
  ['Swiss', () => seed('swiss', 6, { v: 1, swiss: { rounds: 3 } })],
  ['Swiss checked first', () => seed('swiss', 6, { v: 1, swiss: { rounds: 3, check: true } })],
])('%s · the tournament deleted while it was being drawn', (_n, mk) => {
  test('the settings write finds no tournament → not 200 "drawn"', async () => {
    db = mk();
    hook = (t, op, q) => { if (t === 'tournaments' && op === 'select' && q.cols === 'settings, updated_at') db.t('tournaments').splice(0, 1); return null; };
    const r = await generate();
    expect([r.statusCode, r.body.code]).toEqual([503, 'DRAW_NOT_SAVED']);
  });
});
