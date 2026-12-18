/**
 * Board audit round 2 · entries, pairs, the related-entries card and the Swiss desk: a failed read refuses (5xx /
 * ReadFailed) and writes nothing.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
let swissCtx: any = null;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), isPairingsArbiter: jest.fn(async () => false) }));
jest.mock('../controllers/tournaments.controller', () => ({ ...jest.requireActual('../controllers/tournaments.controller'), swissContext: jest.fn(async () => swissCtx), swissRepairDraft: jest.fn(async (f: unknown) => f) }));
// eslint-disable-next-line import/first
import { enterSelf, answerPairInvite, relatedEntries } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { bulkEntries } from '../controllers/bulkAdd.controller';
// eslint-disable-next-line import/first
import { getSwiss } from '../controllers/swiss.controller';
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';

const uid = (n: number) => `00000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`;
const [ORG, RAVI, PRIYA, AMIT, T, TEAM, INV, ENTRY, P, E2, TEAM2] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(uid);
const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
const failWhen = (table: string, when: (q: Q) => boolean) => ({ fail: (t: string, op: string, q: Q) => (t === table && op === 'select' && when(q) ? boom : null) });
const run = async (fn: any, userId: string, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await fn({ userId, params, body, query: {}, headers: {}, header: () => undefined } as any, r);
  return r;
};
const users = [[ORG, 'Org', '9800000001'], [RAVI, 'Ravi', '9800000002'], [PRIYA, 'Priya', '9800000003'], [AMIT, 'Amit', '9800000004']]
  .map(([id, name, phone]) => ({ id, name, username: name!.toLowerCase(), phone: `+91${phone}`, gender: 'male', dob: '1990-01-01', deleted_at: null }));
const tour = (o: object = {}) => ({ id: T, name: 'Open', status: 'upcoming', sport_id: 's', max_teams: 1, created_by: ORG, settings: { v: 1 }, start_date: '2027-01-07', entry_kind: 'singles', fixtures_generated: false, parent_id: null, is_parent: false, ...o });

test('enterSelf: a failed "is it full" count never lands an entry past the cap (pairEntries.controller.ts:169)', async () => {
  const seed = (opts = {}) => fakeDb({
    users, tournaments: [tour({ settings: { v: 1, entry: 'open' } })], tournament_entries: [{ id: 'e0', tournament_id: T, team_id: TEAM, status: 'approved' }],
    teams: [{ id: TEAM, name: 'Priya', kind: 'entry' }], team_members: [{ team_id: TEAM, user_id: PRIYA, role: 'captain' }], tournament_pair_invites: [], tournament_organisers: [],
  }, opts);
  db = seed(); // control: full, so the player waits on the waitlist
  await run(enterSelf, RAVI, { id: T });
  expect(db.t('tournament_entries')[1]!.status).toBe('waitlisted');
  db = seed(failWhen('tournament_entries', (q) => q.cols === 'id' && q.ins.includes('status')));
  const r = await run(enterSelf, RAVI, { id: T });
  expect(r.statusCode).toBeGreaterThanOrEqual(500);
  expect(db.t('tournament_entries')).toHaveLength(1);
  expect(db.t('teams')).toHaveLength(1);
});

test('answerPairInvite: a failed roster read never makes a pair of three (pairEntries.controller.ts:399)', async () => {
  db = fakeDb({
    users, tournaments: [tour({ entry_kind: 'doubles', max_teams: 8 })], teams: [{ id: TEAM, name: 'Ravi / Priya', kind: 'entry' }],
    team_members: [{ id: 'a', team_id: TEAM, user_id: RAVI, role: 'captain' }, { id: 'b', team_id: TEAM, user_id: PRIYA, role: 'vice_captain' }],
    tournament_entries: [{ id: ENTRY, tournament_id: T, team_id: TEAM, status: 'approved' }],
    tournament_pair_invites: [{ id: INV, tournament_id: T, inviter_id: RAVI, invitee_id: AMIT, entry_id: ENTRY, status: 'pending' }],
  }, failWhen('team_members', (q) => q.cols === 'user_id'));
  const r = await run(answerPairInvite, AMIT, { id: T, inviteId: INV, action: 'accept' });
  expect(r.statusCode).toBeGreaterThanOrEqual(500);
  expect(db.t('team_members').map((m) => m.user_id)).toEqual([RAVI, PRIYA]);
  expect(db.t('tournament_pair_invites')[0]!.status).toBe('pending');
});

describe('related entries: a failed read is a 5xx, never "no other entries"', () => {
  const seed = (opts = {}) => fakeDb({
    users, tournaments: [tour({ parent_id: P }), tour({ id: E2, parent_id: P, event_label: 'XD' })],
    tournament_entries: [{ id: 'own', tournament_id: T, team_id: TEAM, status: 'approved' }, { id: 'other', tournament_id: E2, team_id: TEAM2, status: 'approved' }],
    teams: [{ id: TEAM, name: 'Ravi' }, { id: TEAM2, name: 'Ravi / Priya' }],
    team_members: [{ team_id: TEAM, user_id: RAVI }, { team_id: TEAM2, user_id: RAVI }],
  }, opts);
  test('control: the other event’s entry is listed', async () => {
    db = seed();
    expect((await run(relatedEntries, ORG, { id: T, teamId: TEAM })).body.others.map((o: any) => o.entry_id)).toEqual(['other']);
  });
  test.each([
    ['the pair (pairEntries.controller.ts:509)', 'team_members', 'user_id'],
    ['the other events (pairEntries.controller.ts:513)', 'tournaments', 'id, event_label, status'],
    ['their entries (pairEntries.controller.ts:516)', 'tournament_entries', 'id, tournament_id, team_id, status'],
    ['their players (pairEntries.controller.ts:518)', 'team_members', 'team_id, user_id'],
  ])('relatedEntries: failed read of %s', async (_n, table, cols) => {
    db = seed(failWhen(table, (q) => q.cols === cols));
    const r = await run(relatedEntries, ORG, { id: T, teamId: TEAM });
    expect(r.statusCode).toBeGreaterThanOrEqual(500);
    expect(r.body.others).toBeUndefined();
  });
});

test('bulkEntries: a failed approved count is never "there is room" (bulkAdd.controller.ts:228)', async () => {
  const seed = (opts = {}) => fakeDb({
    users, tournaments: [tour()], tournament_entries: [{ id: 'e0', tournament_id: T, team_id: TEAM, status: 'approved' }],
    teams: [{ id: TEAM, name: 'Priya', kind: 'entry' }], team_members: [{ team_id: TEAM, user_id: PRIYA, role: 'captain' }], tournament_organisers: [],
    // integration/next (p5-sec2 SEC-W-2): the organiser follows Ravi, so the line may say why (an unknown account reads CANT_ADD)
    follow_relationships: [{ follower_id: ORG, following_id: RAVI }],
  }, opts);
  const body = { text: 'Ravi, 9800000002' };
  db = seed(); // control
  expect((await run(bulkEntries, ORG, { id: T }, body)).body.lines[0]).toMatchObject({ status: 'error', error: 'This event is full.' });
  db = seed(failWhen('tournament_entries', (q) => q.cols === 'id' && !q.ins.length));
  const r = await run(bulkEntries, ORG, { id: T }, body);
  expect(r.statusCode).toBeGreaterThanOrEqual(500);
  expect(r.body.lines).toBeUndefined();
  expect(db.t('tournament_entries')).toHaveLength(1);
});

test('getSwiss: a failed bye-request read is never "nobody asked" (swiss.controller.ts:107)', async () => {
  swissCtx = { sw: { rounds: 2, paired: 0 }, ms: [], colours: true, scoreIds: [], ids: [], nameOf: new Map(), pts: undefined };
  const seed = (opts = {}) => fakeDb({ tournaments: [tour({ format: 'swiss' })], swiss_bye_requests: [{ id: 'b', tournament_id: T, team_id: TEAM, round: 1, kind: 'half', status: 'pending' }], tournament_organisers: [] }, opts);
  db = seed(); // control
  expect((await run(getSwiss, ORG, { id: T })).body.asked).toHaveLength(1);
  db = seed(failWhen('swiss_bye_requests', () => true));
  await expect(run(getSwiss, ORG, { id: T })).rejects.toThrow(ReadFailed);
});
