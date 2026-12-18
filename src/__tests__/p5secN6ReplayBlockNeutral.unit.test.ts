/**
 * Phase 5 security, re-audit round 6 note (pre-existing): an organiser's add of a pair runs again when a private player
 * confirms she fits (a replay). Its block check (Q47: nobody blocked with the organiser is added) ran on the replay
 * too, and answered the CONFIRMING player "403 You can’t add this player." — so she learned of a block between the
 * organiser and her partner that she isn't party to. Now a replay answers one neutral line; the organiser's own add
 * keeps its words.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const P57 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000057';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const mkDb = () => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false },
    { id: KID, name: 'Kiran', username: 'kiran', gender: 'male', dob: '1990-03-04', show_dob: false },
    { id: P57, name: 'Pup', username: 'p57', gender: 'male', dob: '1970-01-01', show_dob: true },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category: { pairAgeMin: 40 } }, start_date: '2027-03-03', entry_kind: 'doubles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: [], teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [],
});
let db = mkDb();
const blocked = new Set<string>();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async (a: string, b: string) => blocked.has([a, b].sort().join('+'))), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { addPlayersEntry } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const ask = (u: string) => (db.t('tournament_invites') as any[]).find((i) => i.kind === 'eligibility' && i.user_id === u && i.status === 'pending');

beforeEach(() => { db = mkDb(); blocked.clear(); });

test('a block made after the add, between the organiser and her partner: her confirm hears one neutral line, nothing about a block', async () => {
  const add = await run(addPlayersEntry, ORG, { user_ids: [KID, P57] });
  expect(add.body?.confirm_fit).toBe(true);
  blocked.add([ORG, P57].sort().join('+'));
  const acc = await run(answerInvite, KID, {}, { inviteId: ask(KID).id, action: 'accept' });
  expect(acc.statusCode).toBe(409);
  expect(acc.body.code).toBe('ADD_CANT_COMPLETE');
  expect(JSON.stringify(acc.body)).not.toMatch(/block|BLOCKED|can’t add this player/i);
  expect(db.t('tournament_entries')).toHaveLength(0);
});

test('kept: the organiser’s own add of a blocked player keeps its words', async () => {
  blocked.add([ORG, P57].sort().join('+'));
  const add = await run(addPlayersEntry, ORG, { user_ids: [KID, P57] });
  expect(add.statusCode).toBe(403);
  expect(add.body.code).toBe('BLOCKED');
});
