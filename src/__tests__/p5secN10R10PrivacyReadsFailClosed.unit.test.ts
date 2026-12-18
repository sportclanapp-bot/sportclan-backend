/**
 * Phase 5 security, re-audit round 10 N10-4 (private-attribute class, not date of birth): two privacy reads failed OPEN.
 *  - utils/tagPrivacy.taggableBy answered EVERY id when its read failed — a mention notified someone whose "Who can tag
 *    you" is "nobody".
 *  - utils/blocks.blockedUserIds ignored both reads' errors — an empty set, so for that request blocks weren't applied
 *    (feeds, a captain's team add, bulk add, mentions …). isBlockedBetween (the pairwise form) did the same.
 * Both fail CLOSED now, as dobPrivacyFor does: a failed tag read notifies nobody; a failed block read throws (the request
 * answers 500, nothing is shown or done across a block it couldn't check).
 */
import { fakeDb } from './helpers/fakeSupabase';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'; // author / captain
const N = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // "Who can tag you": nobody
const E = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // everyone
const B = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004'; // blocked the team-mate
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010';
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
// eslint-disable-next-line import/first
import { taggableBy } from '../utils/tagPrivacy';
// eslint-disable-next-line import/first
import { blockedUserIds, isBlockedBetween } from '../utils/blocks';
// eslint-disable-next-line import/first
import { addTeamMember } from '../controllers/teams.controller';

const seed = () => { db = fakeDb({
  users: [{ id: A, name: 'A', tag_privacy: 'everyone' }, { id: N, name: 'N', tag_privacy: 'nobody' }, { id: E, name: 'E', tag_privacy: 'everyone' }, { id: B, name: 'B', tag_privacy: 'everyone' }],
  follow_relationships: [], user_blocks: [{ id: 'b1', blocker_id: B, blocked_id: E }],
  teams: [{ id: T, name: 'Lions', deleted_at: null }], team_members: [{ id: 'm1', team_id: T, user_id: A, role: 'captain' }, { id: 'm2', team_id: T, user_id: E, role: 'player' }],
  team_bans: [], team_join_requests: [], notifications: [],
}); };
/** a read of `table` that fails (the query chain answers an error) */
const failReadsOf = (table: string) => {
  const broken: any = { select: () => broken, in: () => broken, eq: () => broken, or: () => broken, is: () => broken, limit: () => broken, order: () => broken, range: () => broken, maybeSingle: () => broken, then: (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: null, error: { code: 'XX000', message: 'read failed' } })) };
  const from = db.client.from; (db.client as any).from = (t: string) => (t === table ? broken : from(t));
};
/** only the reads of user_blocks filtered on `col` fail (one of blockedUserIds' two reads) */
const failBlockReadsOn = (col: string) => {
  const broken: any = { then: (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: null, error: { code: 'XX000', message: 'read failed' } })) };
  broken.order = () => broken; broken.range = () => broken; // integration/next: the reads are paged (unpaged-reads pagedRead)
  const from = db.client.from;
  (db.client as any).from = (t: string) => (t !== 'user_blocks' ? from(t) : { select: (cols: string) => ({ eq: (c: string, v: unknown) => (c === col ? broken : from(t).select(cols).eq(c, v)) }) });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  try { await fn({ userId, params, query: {}, body, headers: {} } as any, r); } catch { r.statusCode = 500; r.body = { threw: true }; } // (Express 5 answers a rejected handler with 500)
  return r;
};

test('taggableBy: a failed read of "Who can tag you" notifies nobody (it notified everyone)', async () => {
  seed();
  expect(await taggableBy(A, [N, E])).toEqual([E]); // control: the setting is honoured
  seed(); failReadsOf('users');
  expect(await taggableBy(A, [N, E])).toEqual([]);
  seed(); failReadsOf('follow_relationships');
  expect(await taggableBy(A, [N, E])).toEqual([]);
});

test('blockedUserIds / isBlockedBetween: a failed block read throws — never "no blocks"', async () => {
  seed();
  expect([...(await blockedUserIds(B))]).toEqual([E]); // control
  expect(await isBlockedBetween(E, B)).toBe(true);
  seed(); failReadsOf('user_blocks');
  await expect(blockedUserIds(B)).rejects.toThrow(/user_blocks read failed/);
  // either of its two reads failing is enough (who she blocked; who blocked her)
  for (const col of ['blocker_id', 'blocked_id']) { seed(); failBlockReadsOn(col); await expect(blockedUserIds(E)).rejects.toThrow(/user_blocks read failed/); }
  seed(); failReadsOf('user_blocks');
  await expect(isBlockedBetween(E, B)).rejects.toThrow(/user_blocks read failed/);
});

test('a captain\'s team add while the block read fails: nothing is added (it added B beside the team-mate B blocked)', async () => {
  seed();
  const ok = await run(addTeamMember, A, { user_id: B }, { id: T });
  expect(ok.statusCode).toBe(403); // control: the block is seen
  seed(); failReadsOf('user_blocks');
  const r = await run(addTeamMember, A, { user_id: B }, { id: T });
  expect(r.statusCode).toBe(500);
  expect(db.t('team_members').map((m: any) => m.user_id)).toEqual([A, E]);
});
