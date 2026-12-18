/**
 * Phase 5 security re-audit F-1 (AUDIT_FIXES_2, 14 Dec 2026): a second ask of the same private player reused the
 * waiting confirm-you-fit invitation unchanged, so its replay stayed the FIRST add's. The organiser added OLD + P57,
 * then changed it to OLD + P24 ("Sent — …" both times); OLD confirmed and OLD + P57 was entered. Likewise a waiting ask
 * from a team entry (no replay) meant a later organiser add never completed. Now a new ask that carries what to do
 * (a replay, a pair) replaces the waiting one's: the player's confirm enters the CURRENT pair.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // private DOB 2009-01-01: 18 on 2027-03-03
const P24 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000024';
const P57 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000057';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const mkDb = (category: Record<string, unknown>, invites: Array<Record<string, unknown>> = []) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false },
    { id: OLD, name: 'Olu', username: 'olu', gender: 'male', dob: '2009-01-01', show_dob: false },
    { id: P24, name: 'Pat', username: 'p24', gender: 'male', dob: '2002-06-01', show_dob: true },
    { id: P57, name: 'Pim', username: 'p57', gender: 'male', dob: '1970-01-01', show_dob: true },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category }, start_date: '2027-03-03', entry_kind: 'doubles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: invites,
  teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [],
});
let db = mkDb({ minAge: 17 });
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { addPlayersEntry } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { answerInvite, listMyInvites } from '../controllers/tournamentInvites.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
/** re-audit round 3 G3: the request as her Invitations list shows it now (a changed one is accepted as looked at again) */
const seenNow = async () => (await run(listMyInvites, OLD)).body.invites.find((i: any) => i.kind === 'eligibility').seen;
const asks = () => db.t('tournament_invites').filter((i: any) => i.kind === 'eligibility' && i.user_id === OLD) as any[];
/** the players of each entry made, by name */
const entered = () => db.t('tournament_entries').map((e: any) => db.t('team_members').filter((m: any) => m.team_id === e.team_id)
  .map((m: any) => (db.t('users').find((u: any) => u.id === m.user_id) as any).name).sort().join('+'));

test('PROBE aud2 F-1: the organiser changes the pending pair (OLD + P57 → OLD + P24); OLD’s confirm enters the CURRENT pair', async () => {
  db = mkDb({ minAge: 17 });
  const a = await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const b = await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] });
  expect(a.body.confirm_fit).toBe(true);
  expect(b.body.confirm_fit).toBe(true);
  expect(asks()).toHaveLength(1); // still one waiting ask (nothing sent twice)
  const acc = await run(answerInvite, OLD, { seen: await seenNow() }, { inviteId: asks()[0].id, action: 'accept' });
  expect(acc.statusCode).toBe(200);
  expect(entered()).toEqual(['Olu+Pat']);
});

test('a waiting ask with nothing to replay (a team entry’s) takes the organiser’s later add: the confirm completes it', async () => {
  db = mkDb({ minAge: 17 }, [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1', kind: 'eligibility', tournament_id: EV, user_id: OLD, team_id: null, role: null, options: null, invited_by: P57, status: 'pending' }]);
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] });
  expect(asks()).toHaveLength(1);
  const acc = await run(answerInvite, OLD, { seen: await seenNow() }, { inviteId: asks()[0].id, action: 'accept' });
  expect(acc.statusCode).toBe(200);
  expect(entered()).toEqual(['Olu+Pat']);
});

test('under a combined-age rule the waiting ask follows the new pair too (its partner, its check)', async () => {
  db = mkDb({ pairAgeMin: 40 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] });
  expect(asks()).toHaveLength(1);
  expect(asks()[0].options.pair).toEqual([OLD, P24].sort());
  const acc = await run(answerInvite, OLD, { seen: await seenNow() }, { inviteId: asks()[0].id, action: 'accept' });
  expect(acc.statusCode).toBe(200); // 18 + 24 ≥ 40: her own check of THIS pair
  expect(entered()).toEqual(['Olu+Pat']);
});
