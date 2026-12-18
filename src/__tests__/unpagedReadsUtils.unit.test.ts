/**
 * Unpaged-reads sweep (18 Dec 2026, Dipak's standing rule "no quantity caps"): the shared helpers in src/utils that read
 * a list with no range — PostgREST answers at most 1000 rows, so the 1001st block, chat, event, organiser, team member
 * or line-up row was silently lost. Each test seeds more than 1000 rows (the fake answers 1000 a request, as PostgREST
 * does) with the row that decides the answer past the 1000th. Test names carry the read's id (UR-nnn, see
 * test-plan/phase5-security/UNPAGED_READS.md): its mutant puts that one read back unpaged and this test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
const mockNotifyUsers = jest.fn(async (..._a: unknown[]) => undefined);
const mockSendPushToUsers = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: (...a: unknown[]) => mockNotifyUsers(...a),
  notifyUser: jest.fn(async () => undefined),
  sendPushToUsers: (...a: unknown[]) => mockSendPushToUsers(...a),
  allowedRecipients: async (ids: string[]) => ids,
}));
const mockAwardCoins = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/coins', () => ({ ...jest.requireActual('../utils/coins'), awardCoins: (...a: unknown[]) => mockAwardCoins(...a) }));

// eslint-disable-next-line import/first
import { blockedUserIds } from '../utils/blocks';
// eslint-disable-next-line import/first
import { handGroupsToHeirsOnDelete } from '../utils/chatHeirsOnDelete';
// eslint-disable-next-line import/first
import { pushChatMessage } from '../utils/chatPush';
// eslint-disable-next-line import/first
import { eventsAsStood } from '../utils/correctionMask';
// eslint-disable-next-line import/first
import { siblingsOf, tell, luckyLosers } from '../utils/drawLinks';
// eslint-disable-next-line import/first
import { eventLimitRefusal } from '../utils/eventLimits';
// eslint-disable-next-line import/first
import { matchChatAudience, syncMatchChatMembers } from '../utils/matchChat';
// eslint-disable-next-line import/first
import { recordDeltas } from '../utils/matchVoid';
// eslint-disable-next-line import/first
import { sharedScheduleFor } from '../utils/sharedCourts';
// eslint-disable-next-line import/first
import { deleteMatching } from '../utils/softDelete';
// eslint-disable-next-line import/first
import { entryPlayers } from '../utils/swissByeRequests';
// eslint-disable-next-line import/first
import { swissDeskPeople, tournamentOrganiserIds } from '../utils/tournamentAuth';
// eslint-disable-next-line import/first
import { tournamentChatAudience, syncTournamentChatMembers, syncTournamentChatsForTeam } from '../utils/tournamentChat';
// eslint-disable-next-line import/first
import { familyIds, refreshParentStatus, eventsOf } from '../utils/tournamentEvents';
// eslint-disable-next-line import/first
import { handTournamentsOnDelete } from '../utils/tournamentHeirsOnDelete';
// eslint-disable-next-line import/first
import { reconcileWinCoins, WIN_COINS } from '../utils/winCoins';

const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb(seed, { maxRows: 1000 }); return mockDb; };
const U = 'user-me';
const lastOf = (p: string) => uid(p, LAST);
beforeEach(() => { mockNotifyUsers.mockClear(); mockSendPushToUsers.mockClear(); mockAwardCoins.mockClear(); });
const recipients = () => mockNotifyUsers.mock.calls.flatMap((c) => c[0] as string[]);

test('UR-141 blockedUserIds: the 1,100th person I blocked is blocked', async () => {
  db({ user_blocks: many(N, (i) => ({ id: uid('b', i), blocker_id: U, blocked_id: uid('u', i) })) });
  const s = await blockedUserIds(U);
  expect(s.size).toBe(N);
  expect(s.has(lastOf('u'))).toBe(true);
});

test('UR-142 blockedUserIds: the 1,100th person who blocked me is hidden too', async () => {
  db({ user_blocks: many(N, (i) => ({ id: uid('b', i), blocker_id: uid('u', i), blocked_id: U })) });
  const s = await blockedUserIds(U);
  expect(s.has(lastOf('u'))).toBe(true);
});

test('UR-143 account deletion: a group I admin past my 1000th chat still gets a new admin', async () => {
  const chats = many(N, (i) => ({ id: uid('c', i), is_group: i === LAST, deleted_at: null }));
  db({
    chats,
    tournaments: [],
    chat_participants: [
      ...many(N, (i) => ({ id: uid('cp', i), chat_id: uid('c', i), user_id: U, role: 'admin', left_at: null, joined_at: '2026-01-01' })),
      { id: 'cp-heir', chat_id: lastOf('c'), user_id: 'heir', role: 'member', left_at: null, joined_at: '2026-02-01' },
    ],
  });
  expect(await handGroupsToHeirsOnDelete(U)).toBe(1);
  expect(mockDb.tables.chat_participants.find((r) => r.id === 'cp-heir')!.role).toBe('admin');
});

test('UR-144 a chat message is pushed to the 1,100th member of a big group', async () => {
  db({
    chats: [{ id: 'chat-1', is_group: true, name: 'Club', deleted_at: null }],
    chat_participants: many(N, (i) => ({ id: uid('cp', i), chat_id: 'chat-1', user_id: uid('u', i), left_at: null })),
    users: many(N, (i) => ({ id: uid('u', i), deleted_at: null, is_test_seed: false })),
    user_blocks: [],
  });
  await pushChatMessage('chat-1', uid('u', 0), 'Asha', 'hello');
  const sent = mockSendPushToUsers.mock.calls.flatMap((c) => (c[0] as Array<{ userId: string }>).map((x) => x.userId));
  expect(sent).toContain(lastOf('u'));
});

test('UR-145 a match under correction is shown as it stood, though 1000 other corrections are open', async () => {
  db({
    tournament_changes: [
      ...many(N, (i) => ({ id: uid('ch', i), kind: 'result_correction', closed_at: null, match_id: uid('other', i) })),
      { id: 'ch-mine', kind: 'result_correction', closed_at: null, match_id: 'm-mine', before: { events: [] } },
    ],
  });
  const out = await eventsAsStood([{ id: 'ev-new', match_id: 'm-mine' }], ['m-mine'], () => true);
  expect(out.find((r) => r.id === 'ev-new')).toBeUndefined(); // the edited events are hidden while it is corrected
});

const events = (parent: string, count: number, extra: (i: number) => Record<string, any> = () => ({})) =>
  many(count, (i) => ({ id: uid('ev', i), parent_id: parent, name: `E${i}`, event_label: `E${i}`, status: 'upcoming', settings: {}, created_at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`, event_order: i, ...extra(i) }));

test('UR-146 siblingsOf: the 1,100th other event of a tournament is in the family', async () => {
  db({ tournaments: [{ id: 'P', parent_id: null, is_parent: true }, ...events('P', N + 1)] });
  const sibs = await siblingsOf({ id: uid('ev', 0), parent_id: 'P' });
  expect(sibs).toHaveLength(N);
  expect(sibs.map((s) => s.id)).toContain(uid('ev', N));
});

test('UR-147 a draw change reaches the 1,100th player of a big team', async () => {
  db({ team_members: many(N, (i) => ({ id: uid('tm', i), team_id: 'team-1', user_id: uid('u', i) })) });
  await tell('team-1', 'Moved', 'You moved', 'T1');
  expect(recipients()).toContain(lastOf('u'));
});

test('UR-148 lucky losers: a qualifying loser already entered (the 1,100th entry) is not offered again', async () => {
  db({
    tournaments: [{ id: 'P', parent_id: null }, { id: 'MAIN', parent_id: 'P', name: 'Main', settings: {} }, { id: 'Q', parent_id: 'P', name: 'Qual', status: 'live', settings: { qualifying: { into: 'MAIN' } } }],
    tournament_entries: many(N, (i) => ({ id: uid('e', i), tournament_id: 'MAIN', team_id: uid('t', i), status: 'approved' })),
    matches: [{ id: 'qf', tournament_id: 'Q', next_match_id: null, voided_at: null, match_no: 1, winner_team_id: 'winner', team_a_id: 'winner', team_b_id: lastOf('t'), team_a_name: 'W', team_b_name: 'L' }],
  });
  expect(await luckyLosers({ id: 'MAIN', parent_id: 'P' })).toEqual([]);
});

test('UR-149 event limits: a player in a 1,100th event of the tournament is at the limit', async () => {
  db({
    tournaments: [{ id: 'P', parent_id: null, settings: { eventLimits: { total: 1 } } }, { id: 'NEW', parent_id: 'P', entry_kind: 'singles', settings: {}, status: 'upcoming' }, ...events('P', N, () => ({ entry_kind: 'singles' }))],
    tournament_entries: [{ id: 'e-x', tournament_id: lastOf('ev'), team_id: 'team-x', status: 'approved' }],
    team_members: [{ id: 'tm-x', team_id: 'team-x', user_id: U }],
  });
  const r = await eventLimitRefusal({ id: 'NEW', parent_id: 'P', entry_kind: 'singles', settings: {} }, [U], new Map(), null);
  expect(r?.body.code).toBe('EVENT_LIMIT');
});

const lineup = (match: string, count: number, side = (_i: number) => 'A') =>
  many(count, (i) => ({ id: uid('mp', i), match_id: match, user_id: uid('u', i), team_side: side(i) }));

test('UR-150 a match chat\'s audience has the 1,100th player', async () => {
  db({ matches: [{ id: 'm1', chat_id: 'chat-m', created_by: 'creator' }], match_participants: lineup('m1', N), users: [] });
  const a = await matchChatAudience('m1');
  expect(a!.players.has(lastOf('u'))).toBe(true);
});

test('UR-151 a match chat already holding 1,100 players adds nobody back', async () => {
  db({
    // integration/next (p5-sec2 SEC-W-9): the sync adds only people who said yes; a tournament fixture's line-up entered the
    // tournament, so all 1,100 may be added — a chat read that stops at 1,000 would add the last 100 back
    matches: [{ id: 'm1', chat_id: 'chat-m', created_by: 'creator', tournament_id: 't1' }],
    match_participants: lineup('m1', N),
    users: [],
    chat_participants: [{ id: 'cp-c', chat_id: 'chat-m', user_id: 'creator', role: 'admin', left_at: null }, ...many(N, (i) => ({ id: uid('cp', i), chat_id: 'chat-m', user_id: uid('u', i), role: 'member', left_at: null }))],
  });
  expect(await syncMatchChatMembers('m1')).toEqual({ added: 0, removed: 0 });
});

test('UR-152 voiding takes the result back from the 1,100th player too', async () => {
  db({ matches: [{ id: 'm1', status: 'completed', is_ranked: true, voided_at: null, winner_team_id: null, score_summary: { winner_side: 'A' } }], match_participants: lineup('m1', N), rating_history: [] });
  const d = await recordDeltas('m1');
  expect(d).toHaveLength(N);
  expect(d.find((x) => x.user_id === lastOf('u'))?.wins).toBe(1);
});

test('UR-153 voiding takes back the 1,100th player\'s rating change', async () => {
  db({
    matches: [{ id: 'm1', status: 'completed', is_ranked: true, voided_at: null, winner_team_id: null, score_summary: { winner_side: 'A' } }],
    match_participants: lineup('m1', N),
    rating_history: many(N, (i) => ({ id: uid('rh', i), match_id: 'm1', user_id: uid('u', i), delta: i === LAST ? 17 : 0 })),
  });
  const d = await recordDeltas('m1');
  expect(d.find((x) => x.user_id === lastOf('u'))?.rating).toBe(17);
});

test('UR-161 shared courts: a court taken in the 1,100th other event is busy', async () => {
  db({
    tournaments: [{ id: 'P', parent_id: null }, { id: 'ME', parent_id: 'P' }, ...events('P', N)],
    matches: [{ id: 'mx', tournament_id: lastOf('ev'), scheduled_at: '2026-12-20T04:30:00Z', ground_label: 'Court 9', team_a_id: null, team_b_id: null, status: 'scheduled', voided_at: null }],
    team_members: [],
  });
  const s = await sharedScheduleFor({ id: 'ME', parent_id: 'P' }, [], '2026-12-20', 30);
  expect(s!.busyGrounds.map((g) => g.ground)).toContain('Court 9');
});

test('UR-162 deleteMatching removes all 1,100 rows it selects, not the first 1000', async () => {
  db({ match_participants: lineup('m1', N) });
  const out = await deleteMatching('match_participants', (q) => q.eq('match_id', 'm1'), U, 'test');
  expect(out.count).toBe(N);
  expect(mockDb.tables.match_participants).toHaveLength(0);
});

test('UR-163 a Swiss bye request is told to the 1,100th player of the entry', async () => {
  db({ team_members: many(N, (i) => ({ id: uid('tm', i), team_id: 'team-1', user_id: uid('u', i) })) });
  expect(await entryPlayers('team-1')).toContain(lastOf('u'));
});

test('UR-164 the Swiss desk includes the 1,100th pairings official', async () => {
  db({ tournaments: [{ id: 'T', parent_id: null, created_by: 'creator' }], tournament_organisers: [], tournament_officials: many(N, (i) => ({ id: uid('o', i), tournament_id: 'T', user_id: uid('u', i), role: 'chief_referee' })) });
  expect(await swissDeskPeople('T')).toContain(lastOf('u'));
});

test('UR-165 tournamentOrganiserIds includes the 1,100th co-organiser', async () => {
  db({ tournaments: [{ id: 'T', parent_id: null, created_by: 'creator' }], tournament_organisers: many(N, (i) => ({ id: uid('o', i), tournament_id: 'T', user_id: uid('u', i) })) });
  expect(await tournamentOrganiserIds('T')).toContain(lastOf('u'));
});

test('UR-166 a tournament chat\'s organisers include the 1,100th co-organiser', async () => {
  db({ tournaments: [{ id: 'T', parent_id: null, is_parent: false, created_by: 'creator' }], tournament_organisers: many(N, (i) => ({ id: uid('o', i), tournament_id: 'T', user_id: uid('u', i) })), tournament_entries: [] });
  const a = await tournamentChatAudience('T');
  expect(a!.organisers.has(lastOf('u'))).toBe(true);
});

test('UR-167 a tournament chat already holding 1,100 organisers adds nobody back', async () => {
  db({
    tournaments: [{ id: 'T', parent_id: null, is_parent: false, created_by: 'creator', sport_metadata: { _chat_id: 'chat-t' } }],
    tournament_organisers: many(N, (i) => ({ id: uid('o', i), tournament_id: 'T', user_id: uid('u', i) })),
    tournament_entries: [],
    chat_participants: [{ id: 'cp-c', chat_id: 'chat-t', user_id: 'creator', role: 'admin', left_at: null }, ...many(N, (i) => ({ id: uid('cp', i), chat_id: 'chat-t', user_id: uid('u', i), role: 'admin', left_at: null }))],
  });
  expect(await syncTournamentChatMembers('T')).toEqual({ added: 0, removed: 0 });
});

test('UR-168 a team\'s roster change reaches the chat of its 1,100th tournament', async () => {
  db({
    tournaments: many(N, (i) => ({ id: uid('t', i), parent_id: null, is_parent: false, created_by: 'creator', sport_metadata: i === LAST ? { _chat_id: 'chat-last' } : {} })),
    tournament_entries: many(N, (i) => ({ id: uid('e', i), tournament_id: uid('t', i), team_id: 'team-1', status: 'approved' })),
    tournament_organisers: [],
    team_members: [{ id: 'tm-1', team_id: 'team-1', user_id: 'player-1' }],
    chat_participants: [],
  });
  await syncTournamentChatsForTeam('team-1');
  expect(mockDb.tables.chat_participants.filter((r) => r.chat_id === 'chat-last').map((r) => r.user_id)).toContain('player-1');
});

test('UR-169 familyIds lists the 1,100th event', async () => {
  db({ tournaments: [{ id: 'P', parent_id: null, is_parent: true }, ...events('P', N)] });
  const ids = await familyIds('P');
  expect(ids).toHaveLength(N + 1);
  expect(ids).toContain(lastOf('ev'));
});

test('UR-170 a tournament is not "completed" while its 1,001st+ events still play', async () => {
  db({ tournaments: [{ id: 'P', parent_id: null, is_parent: true, status: 'live' }, ...events('P', N, (i) => ({ status: i < 1000 ? 'completed' : 'live' }))] });
  expect(await refreshParentStatus('P')).toBe('live');
  expect(mockDb.tables.tournaments.find((t) => t.id === 'P')!.status).toBe('live');
});

test('UR-171 eventsOf lists all 1,100 events', async () => {
  db({ tournaments: events('P', N), tournament_entries: [] });
  const ev = await eventsOf('P');
  expect(ev).toHaveLength(N);
});

test('UR-172 eventsOf counts all 1,100 entries of an event', async () => {
  db({ tournaments: events('P', 2), tournament_entries: many(N, (i) => ({ id: uid('e', i), tournament_id: uid('ev', 1), team_id: uid('t', i), status: 'approved' })) });
  const ev = await eventsOf('P');
  expect(ev.find((e) => e.id === uid('ev', 1))!.entries_count).toBe(N);
});

test('UR-173 account deletion hands over the 1,100th tournament I run', async () => {
  db({
    tournaments: many(N, (i) => ({ id: uid('t', i), name: `T${i}`, created_by: U, parent_id: null, status: 'upcoming' })),
    tournament_organisers: [{ id: 'o-1', tournament_id: lastOf('t'), user_id: 'co', created_at: '2026-01-01' }],
    users: [{ id: 'co', deleted_at: null }],
    content_reports: [],
  });
  const out = await handTournamentsOnDelete(U);
  expect(out.handed).toEqual([{ id: lastOf('t'), to: 'co' }]);
});

test('UR-174 account deletion finds a live co-organiser past 1000 deleted ones', async () => {
  db({
    tournaments: [{ id: 'T', name: 'T', created_by: U, parent_id: null, status: 'upcoming' }],
    tournament_organisers: many(N, (i) => ({ id: uid('o', i), tournament_id: 'T', user_id: uid('u', i), created_at: `2026-01-01T00:00:00.${String(i).padStart(4, '0')}Z` })),
    users: many(N, (i) => ({ id: uid('u', i), deleted_at: i === LAST ? null : '2026-06-01' })),
    content_reports: [],
  });
  const out = await handTournamentsOnDelete(U);
  expect(out.handed).toEqual([{ id: 'T', to: lastOf('u') }]);
});

const winMatch = (extra: Record<string, any> = {}) => ({ id: 'm1', status: 'completed', is_ranked: true, voided_at: null, winner_team_id: null, team_a_id: null, team_b_id: null, team_a_name: 'A', team_b_name: 'B', score_summary: { winner_side: 'A' }, ...extra });

test('UR-175 a restored win pays the 1,100th winner too', async () => {
  db({ matches: [winMatch()], match_participants: lineup('m1', N), coin_events: [], users: [] });
  await reconcileWinCoins('m1');
  expect(mockAwardCoins.mock.calls.map((c) => c[0])).toContain(lastOf('u'));
});

test('UR-176 a winner already paid (the 1,100th coin row) is not paid twice', async () => {
  db({
    matches: [winMatch()],
    match_participants: lineup('m1', N),
    coin_events: many(N, (i) => ({ id: uid('ce', i), user_id: uid('u', i), event_type: 'win_match_m1', coins: WIN_COINS })),
    users: [],
  });
  await reconcileWinCoins('m1');
  expect(mockAwardCoins).not.toHaveBeenCalled();
});


// eslint-disable-next-line import/first
import { pagedRead, pagedReadIn } from '../utils/selectAll';

describe('pagedRead / pagedReadIn answer as the plain read did', () => {
  const answering = (r: { data: unknown; error: unknown }) => () => ({ order: () => ({ range: async () => r }) });
  const throwing = () => () => ({ order: () => ({ range: async () => { throw new Error('socket hang up'); } }) });
  test('an error answer is { data: null, error }, never a throw', async () => {
    await expect(pagedRead(answering({ data: null, error: { message: 'boom' } }))).resolves.toEqual({ data: null, error: { message: 'boom' } });
    await expect(pagedReadIn(['a'], () => answering({ data: null, error: { message: 'boom' } })())).resolves.toEqual({ data: null, error: { message: 'boom' } });
  });
  test('a thrown exception goes up, as the plain read\'s would', async () => {
    await expect(pagedRead(throwing())).rejects.toThrow('socket hang up');
    await expect(pagedReadIn(['a'], () => throwing()())).rejects.toThrow('socket hang up');
  });
});
