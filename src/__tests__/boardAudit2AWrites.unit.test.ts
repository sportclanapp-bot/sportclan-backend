/**
 * Board audit round 2 (17 Dec 2026, the S1 class) · claims and multi-step writes outside the draws: a failed write puts
 * back what was written, says so, and a retry succeeds.
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
type Q = { cols: string | null; ins: string[] };
let hook: ((t: string, op: Op, q: Q) => { message: string; code?: string } | null) | null = null;
let db = fakeDb();
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => { hook = null; return fakeDb(seed, { jsonPaths: true, fail: (t, op, q) => hook?.(t, op, q) ?? null }); };
const failNth = (table: string, op: Op, n: number) => {
  let seen = 0;
  hook = (t, o) => (t === table && o === op && ++seen === n ? { message: 'write failed', code: '57014' } : null);
};
const failAll = (table: string, op: Op) => { hook = (t, o) => (t === table && o === op ? { message: 'write failed', code: '57014' } : null); };

let mockSlug = 'football';
let mockSportCheck: (n: number) => Promise<string | null> = async () => null;
let mockSportChecks = 0;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => mockSportCheck(++mockSportChecks)) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()), targetUserHidden: jest.fn(async () => false) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { replaceWithdrawnTeam, createTournament, ladderAfterResult, ladderOrder } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { replaceVoidedMatch } from '../controllers/matchReplace.controller';
// eslint-disable-next-line import/first
import { enterInto } from '../utils/drawLinks';
// eslint-disable-next-line import/first
import { answerPairInvite } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { createDecider } from '../controllers/decider.controller';

const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
// integration/next (board + p5-sec2 SEC-W-8): a replacement team the organiser doesn't run is replaced when its captain accepts —
// the take-over below is that accepted replay (req.internal.acceptedInvite; no request body can set it)
const run = async (fn: any, userId: string, params: object, body: object = {}) => { const r = res(); await fn({ userId, params, body, query: {}, headers: {}, header: () => undefined, ...(fn === replaceWithdrawnTeam ? { internal: { acceptedInvite: true } } : {}) } as any, r); return r; };
const uid = (n: number) => `00000000-0000-4000-8000-${String(700 + n).padStart(12, '0')}`;
beforeEach(() => { hook = null; mockSlug = 'football'; mockSportCheck = async () => null; mockSportChecks = 0; jest.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

/* ---- 5 · replace a withdrawn team ---- */
const [TID, W, X, Y, R] = [uid(1), uid(2), uid(3), uid(4), uid(5)];
const fx = (id: string, a: string, b: string) => ({ id, tournament_id: TID, team_a_id: a, team_b_id: b, team_a_name: `n-${a}`, team_b_name: `n-${b}`, status: 'abandoned', winner_team_id: a === W ? b : a, score_summary: { walkover: true, withdrawal: true }, result_type: 'walkover', round: 1, group_label: null, voided_at: null });
const replaceSeed = () => mkDb({
  tournaments: [{ id: TID, name: 'League', format: 'league', sport_id: 's', created_by: 'org', status: 'live', settings: null, entry_kind: 'team', max_teams: 8, fixtures_generated: true, parent_id: null }],
  teams: [W, X, Y, R].map((id) => ({ id, name: `n-${id}`, sport_id: 's', kind: 'club', deleted_at: null })),
  tournament_entries: [W, X, Y].map((t, i) => ({ id: `e${i}`, tournament_id: TID, team_id: t, status: t === W ? 'withdrawn' : 'approved', seed: i + 1, group_label: null, team: { name: `n-${t}` } })),
  matches: [fx('m1', W, X), fx('m2', Y, W)], team_members: [], tournament_changes: [],
});

test('5 · a take-over that fails: the fixture already moved is put back, the new entry is not left approved, 503; a retry hands both over', async () => {
  db = replaceSeed();
  const before = db.t('matches').map((m) => ({ ...m }));
  failNth('matches', 'update', 2);
  const r = await run(replaceWithdrawnTeam, 'org', { id: TID, entryId: 'e0' }, { team_id: R });
  expect([r.statusCode, r.body.code]).toEqual([503, 'REPLACE_NOT_SAVED']);
  expect(db.t('matches').map(({ updated_at: _u, ...m }) => m)).toEqual(before);
  expect(db.t('tournament_entries').filter((e) => e.team_id === R).map((e) => e.status)).toEqual(['rejected']);
  hook = null;
  const again = await run(replaceWithdrawnTeam, 'org', { id: TID, entryId: 'e0' }, { team_id: R });
  expect([again.statusCode, again.body.fixtures]).toEqual([200, 2]);
  expect(db.t('matches').map((m) => [m.team_a_id, m.team_b_id])).toEqual([[R, X], [Y, R]]);
});

/* ---- 6 · replace a voided fixture ---- */
const VM = uid(10);
const voidSeed = () => mkDb({
  tournaments: [{ id: 't1', created_by: 'org', format: 'knockout', status: 'live', settings: null }],
  matches: [{ id: VM, sport_id: 's', tournament_id: 't1', status: 'completed', voided_at: '2026-12-01T00:00:00Z', replaced_by: null, round: 1, match_no: 0, team_a_id: 'A', team_b_id: 'B', team_a_name: 'A', team_b_name: 'B', winner_team_id: 'A', next_match_id: null, loser_next_match_id: null, score_summary: {} }],
  match_participants: [{ id: 'p1', match_id: VM, user_id: 'ua', team_side: 'A', role: 'player' }, { id: 'p2', match_id: VM, user_id: 'ub', team_side: 'B', role: 'player' }],
});

test('6 · the line-up copy fails: the copy is taken out, the claim freed, 503; a retry makes it with its line-up', async () => {
  db = voidSeed();
  failNth('match_participants', 'insert', 1);
  const r = await run(replaceVoidedMatch, 'org', { id: VM });
  expect([r.statusCode, r.body.code]).toEqual([503, 'REPLACE_NOT_SAVED']);
  expect(db.t('matches').map((m) => m.id)).toEqual([VM]);
  expect(db.t('matches')[0]!.replaced_by).toBeNull();
  expect(db.t('match_participants').map((p) => p.id)).toEqual(['p1', 'p2']);
  hook = null;
  const again = await run(replaceVoidedMatch, 'org', { id: VM });
  expect(again.statusCode).toBe(200);
  const copy = db.t('matches').find((m) => m.id !== VM)!;
  expect(db.t('matches')[0]!.replaced_by).toBe(copy.id);
  expect(db.t('match_participants').filter((p) => p.match_id === copy.id)).toHaveLength(2);
});

/* ---- 7 · enterInto ---- */
describe('7 · enterInto does not swallow a failed write', () => {
  test('the insert fails: it throws; a retry enters the team', async () => {
    db = mkDb({ tournament_entries: [] });
    failAll('tournament_entries', 'insert');
    await expect(enterInto('t', 'team', 'Q')).rejects.toThrow('write failed');
    expect(db.t('tournament_entries')).toHaveLength(0);
    hook = null;
    await expect(enterInto('t', 'team', 'Q')).resolves.toBe(true);
    expect(db.t('tournament_entries')).toHaveLength(1);
  });
  test('the re-approving update fails: it throws', async () => {
    db = mkDb({ tournament_entries: [{ id: 'e', tournament_id: 't', team_id: 'team', status: 'withdrawn' }] });
    failAll('tournament_entries', 'update');
    await expect(enterInto('t', 'team', 'Q')).rejects.toThrow('write failed');
    expect(db.t('tournament_entries')[0]!.status).toBe('withdrawn');
  });
  test('control: a full draw’s refusal is still just "not added"', async () => {
    db = mkDb({ tournament_entries: [] });
    hook = (t, op) => (op === 'insert' ? { message: 'TOURNAMENT_FULL', code: 'P0001' } : null);
    await expect(enterInto('t', 'team', 'Q')).resolves.toBe(false);
  });
});

/* ---- 8 · partner change ---- */
const [ORG, RAVI, PRIYA, AMIT, XD, TEAM, INV, ENTRY] = [uid(20), uid(21), uid(22), uid(23), uid(24), uid(25), uid(26), uid(27)];
const pairSeed = () => mkDb({
  users: [[RAVI, 'Ravi'], [PRIYA, 'Priya'], [AMIT, 'Amit']].map(([id, name]) => ({ id, name, username: name!.toLowerCase(), gender: 'male', dob: '1995-05-01' })),
  tournaments: [{ id: XD, name: 'Doubles', status: 'upcoming', sport_id: 's', max_teams: 8, created_by: ORG, settings: null, start_date: '2027-01-07', entry_kind: 'doubles', fixtures_generated: false, parent_id: null }],
  teams: [{ id: TEAM, name: 'Ravi / Priya', kind: 'entry', sport_id: 's', deleted_at: null }],
  team_members: [{ id: 'tm1', team_id: TEAM, user_id: RAVI, role: 'captain' }, { id: 'tm2', team_id: TEAM, user_id: PRIYA, role: 'vice_captain' }],
  tournament_entries: [{ id: ENTRY, tournament_id: XD, team_id: TEAM, status: 'approved' }],
  tournament_pair_invites: [{ id: INV, tournament_id: XD, inviter_id: RAVI, invitee_id: AMIT, entry_id: ENTRY, status: 'pending' }],
});
const roster = () => db.t('team_members').map((m) => `${m.user_id}:${m.role}`).sort();
const BEFORE = [`${RAVI}:captain`, `${PRIYA}:vice_captain`];
const accept = () => run(answerPairInvite, AMIT, { id: XD, inviteId: INV, action: 'accept' });

describe('8 · a partner change that is not saved leaves the pair as it was', () => {
  test('the new partner isn’t inserted: 503 PARTNER_NOT_SAVED, the old partner still there; a retry changes it', async () => {
    db = pairSeed();
    failAll('team_members', 'insert');
    const r = await accept();
    expect([r.statusCode, r.body.code]).toEqual([503, 'PARTNER_NOT_SAVED']);
    expect(roster()).toEqual(BEFORE);
    expect(db.t('tournament_pair_invites')[0]!.status).toBe('pending');
    hook = null;
    expect((await accept()).statusCode).toBe(200);
    expect(roster()).toEqual([`${RAVI}:captain`, `${AMIT}:vice_captain`]);
  });
  test('the old partner isn’t removed: 503, and the new one is taken back out', async () => {
    db = pairSeed();
    // deleteMatching's own read of the rows to remove (.select('id') … .in('user_id', old))
    hook = (t, op, q) => (t === 'team_members' && op === 'select' && q.cols === 'id' && q.ins.includes('user_id') ? { message: 'delete failed' } : null);
    const r = await accept();
    expect([r.statusCode, r.body.code]).toEqual([503, 'PARTNER_NOT_SAVED']);
    expect(roster()).toEqual(BEFORE);
    expect(db.t('tournament_pair_invites')[0]!.status).toBe('pending');
  });
});

/* ---- 9 · a tournament made of events ---- */
const EVENTS = [{ label: 'MS', entry_kind: 'singles', format: 'knockout', max_teams: 8 }, { label: 'WS', entry_kind: 'singles', format: 'knockout', max_teams: 8 }];
const KEY = uid(30);
const createBody = { sport_id: 's', name: 'Open Meet', venue: 'Hall', start_date: '2027-01-01', end_date: '2027-01-02', events: EVENTS, idempotency_key: KEY };
const create = () => run(createTournament, ORG, {}, createBody);

describe('9 · events not made: the parent does not stay to be replayed', () => {
  // the sport is checked once for the parent and once per event before anything is written (calls 1–3), then
  // again for each event once the parent is in (calls 4–5)
  test.each([
    ['an event is refused after the parent insert', async (n: number): Promise<string | null> => (n === 4 ? 'This sport is not available' : null), 400],
    ['a throw after the parent insert', async (n: number): Promise<string | null> => { if (n === 4) throw new Error('boom'); return null; }, 500],
  ] as const)('%s: no parent left; a retry with the same key makes it whole', async (_n, check, status) => {
    mockSlug = 'badminton'; // a sport with singles events
    db = mkDb({ tournaments: [], chats: [], chat_participants: [] });
    mockSportCheck = check;
    const r = await create();
    expect(r.statusCode).toBe(status);
    expect(db.t('tournaments')).toHaveLength(0);
    mockSportCheck = async () => null;
    const again = await create();
    expect([again.statusCode, again.body.replayed]).toEqual([200, undefined]);
    expect(again.body.tournament.events.map((e: any) => e.event_label)).toEqual(['MS', 'WS']);
    expect(db.t('tournaments')).toHaveLength(3);
  });
});

/* ---- 10 · ladder ---- */
const order = async () => (await ladderOrder('T')).map((r) => r.team_id).join(' ');
const ladderSeed = () => mkDb({
  tournaments: [{ id: 'T', format: 'ladder', status: 'live', settings: { ladder: { move: 'leapfrog' } } }],
  tournament_entries: ['A', 'B', 'C', 'D', 'E'].map((x, i) => ({ id: `e${x}`, tournament_id: 'T', team_id: x, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', team: { name: x } })),
  matches: [{ id: 'ec', tournament_id: 'T', team_a_id: 'E', team_b_id: 'C', winner_team_id: 'E', status: 'completed', voided_at: null, score_summary: { result: 'E won' } }],
});
const ec = { id: 'ec', tournament_id: 'T', team_a_id: 'E', team_b_id: 'C', winner_team_id: 'E' };

test('10 · a ladder place isn’t saved: order and move put back, the error propagates; a retry moves it once', async () => {
  db = ladderSeed();
  failNth('tournament_entries', 'update', 2);
  await expect(ladderAfterResult(ec)).rejects.toThrow('write failed');
  expect(await order()).toBe('A B C D E');
  expect(db.t('matches')[0]!.score_summary).toEqual({ result: 'E won' });
  hook = null;
  await ladderAfterResult(ec);
  expect(await order()).toBe('A B E C D');
  expect(db.t('matches')[0]!.score_summary.ladder_move.before).toEqual(['A', 'B', 'C', 'D', 'E']);
});

/* ---- 11 · decider ---- */
const [DT, DA, DB] = [uid(40), uid(41), uid(42)];
const deciderSeed = () => mkDb({
  tournaments: [{ id: DT, name: 'RR', status: 'live', format: 'round_robin', sport_id: 's', settings: null, champion_team_id: null, match_rules: null, entry_kind: 'team' }],
  tournament_entries: [DA, DB].map((t) => ({ id: `e${t}`, tournament_id: DT, team_id: t, status: 'approved', group_label: null })),
  teams: [DA, DB].map((id) => ({ id, name: id })), matches: [],
});

test('11 · the decider isn’t saved on the tournament: the match made for it is taken out; a retry makes one', async () => {
  db = deciderSeed();
  failAll('tournaments', 'update');
  const r = await run(createDecider, 'org', { id: DT }, { team_ids: [DA, DB] });
  expect(r.statusCode).toBe(500);
  expect(db.t('matches')).toHaveLength(0);
  expect(db.t('deleted_records').filter((x) => x.table_name === 'matches')).toHaveLength(1);
  hook = null;
  const again = await run(createDecider, 'org', { id: DT }, { team_ids: [DA, DB] });
  expect(again.statusCode).toBe(201);
  expect(db.t('matches').map((m) => m.id)).toEqual([again.body.match_id]);
});
