/**
 * Phase 5 security S-12: a match's creator / organiser could name anyone as its umpire, scorer or an assistant —
 * someone who had blocked them too. Being named puts the person in the match's chat and sends a push; switching the
 * seat back and forth sent "You're the scorer" / "You're no longer the scorer" every time, across the block.
 * Naming someone blocked either way is refused now, and a removal notice never crosses a block.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, '0')}`;
const ME = id(1); const VICTIM = id(2); const FRIEND = id(3); const OLD = id(4);
const FB = 'sport-football';
const M = id(100);
const mkDb = () => fakeDb({
  sports: [{ id: FB, slug: 'football' }],
  users: [ME, VICTIM, FRIEND, OLD].map((u, i) => ({ id: u, name: `U${i}`, username: `u${i}`, deleted_at: null })),
  matches: [{ id: M, sport_id: FB, tournament_id: null, created_by: ME, status: 'scheduled', umpire_id: null, scorer_id: OLD, is_ranked: false, team_a_name: 'Lions', team_b_name: 'Tigers' }],
  match_officials: [],
  match_participants: [],
  user_blocks: [{ id: id(50), blocker_id: VICTIM, blocked_id: ME }, { id: id(51), blocker_id: OLD, blocked_id: ME }],
});
let db = mkDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const sent: Array<{ userId: string; type: string }> = [];
jest.mock('../utils/notify', () => ({
  notifyUser: jest.fn(async (n: { userId: string; type: string }) => { sent.push(n); }),
  notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []),
}));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/matchChat', () => ({ ...jest.requireActual('../utils/matchChat'), syncMatchChatMembers: jest.fn() }));

// eslint-disable-next-line import/first
import { setMatchOfficials } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { setMatchAssistants } from '../controllers/matchOfficials.controller';

const run = async (fn: any, body: object) => {
  const r: any = { statusCode: 200, body: null, on: jest.fn(), once: jest.fn(), setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: ME, params: { id: M }, body, query: {}, headers: {} } as any, r);
  return r;
};
const match = () => db.t('matches').find((m) => m.id === M)!;
beforeEach(() => { db = mkDb(); sent.length = 0; });

test('naming someone who blocked me as scorer is refused; nothing changes, nobody told', async () => {
  const r = await run(setMatchOfficials, { scorer_id: VICTIM });
  expect([r.statusCode, r.body.code]).toEqual([403, 'BLOCKED']);
  expect(match().scorer_id).toBe(OLD);
  expect(sent).toEqual([]);
});

test('naming a friend works; the old scorer who blocked me is not told', async () => {
  const r = await run(setMatchOfficials, { scorer_id: FRIEND });
  expect(r.statusCode).toBe(200);
  expect(match().scorer_id).toBe(FRIEND);
  expect(sent.map((n) => `${n.userId === FRIEND ? 'friend' : n.userId === OLD ? 'old' : '?'} ${n.type}`)).toEqual(['friend match_official_assigned']);
});

test('an assistant seat for someone who blocked me is refused', async () => {
  const r = await run(setMatchAssistants, { assignments: [{ role: 'assistant_referee_1', user_id: VICTIM }] });
  expect([r.statusCode, r.body.code]).toEqual([403, 'BLOCKED']);
  expect(db.t('match_officials')).toHaveLength(0);
});
