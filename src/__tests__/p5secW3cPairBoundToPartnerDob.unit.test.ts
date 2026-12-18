/**
 * Phase 5 security SEC-W-3c follow-up (found while fixing re-audit B1-a, 14 Dec 2026): a pair's confirmation was for the
 * pair (two ids) only. Its partner's own birth date is the partner's to change — so an organiser who paired HIMSELF
 * with her once (she confirmed: entered) could withdraw, move his own birth date a year at a time and re-add the same
 * pair: the pair-age yes / no read her private birth date again on every try. Now a pair's confirmation holds only
 * while the partner's birth date is the one it was confirmed with; changed, she is asked again (the same answer
 * whatever the dates are).
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'; // the organiser, who also plays (private DOB, his to edit)
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private DOB 2010-03-04: 16 on 2027-03-03
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const mkDb = () => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1990-01-01', show_dob: false },
    { id: KID, name: 'Kiran', username: 'kiran', gender: 'male', dob: '2010-03-04', show_dob: false },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category: { pairAgeMin: 40 } }, start_date: '2027-03-03', entry_kind: 'doubles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: [],
  teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [],
});
let db = mkDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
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
const live = () => db.t('tournament_entries').filter((e: any) => e.status !== 'withdrawn');
/** the organiser pairs himself with her; she confirms (36 + 16 ≥ 40: entered); he withdraws it and sets his own DOB */
const confirmedThenOwnDob = async (dob: string) => {
  db = mkDb();
  await run(addPlayersEntry, ORG, { user_ids: [ORG, KID] });
  const ask = db.t('tournament_invites').find((i: any) => i.kind === 'eligibility' && i.user_id === KID && i.status === 'pending') as any;
  expect((await run(answerInvite, KID, {}, { inviteId: ask.id, action: 'accept' })).statusCode).toBe(200);
  expect(live()).toHaveLength(1);
  for (const e of db.t('tournament_entries')) (e as any).status = 'withdrawn';
  (db.t('users').find((u: any) => u.id === ORG) as any).dob = dob;
};

test('the same pair again after the partner moved his own birth date: the same answer for 23 and 24 — she is asked again', async () => {
  await confirmedThenOwnDob('2003-06-01'); // 23: 23 + 16 < 40
  const a23 = await run(addPlayersEntry, ORG, { user_ids: [ORG, KID] });
  const n23 = live().length;
  await confirmedThenOwnDob('2002-06-01'); // 24: 24 + 16 ≥ 40
  const a24 = await run(addPlayersEntry, ORG, { user_ids: [ORG, KID] });
  expect(JSON.stringify({ s: a23.statusCode, b: a23.body })).toBe(JSON.stringify({ s: a24.statusCode, b: a24.body }));
  expect(a23.body).toEqual(expect.objectContaining({ confirm_fit: true, entry: null }));
  expect([n23, live().length]).toEqual([0, 0]);
});

test('unchanged, the same pair is not asked again (her confirmation still holds)', async () => {
  await confirmedThenOwnDob('1990-01-01');
  const again = await run(addPlayersEntry, ORG, { user_ids: [ORG, KID] });
  expect(again.statusCode).toBe(200);
  expect(again.body.entry).toBeTruthy();
});

test('two private players: a confirm that finds the partner’s confirmation stale asks the partner again — the entry still completes', async () => {
  const X = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
  db = mkDb();
  db.t('users').push({ id: X, name: 'Xavi', username: 'xavi', gender: 'male', dob: '2015-01-01', show_dob: false }); // 11
  await run(addPlayersEntry, ORG, { user_ids: [KID, X] });
  const askOf = (u: string) => db.t('tournament_invites').find((i: any) => i.kind === 'eligibility' && i.user_id === u && i.status === 'pending') as any;
  expect((await run(answerInvite, KID, {}, { inviteId: askOf(KID).id, action: 'accept' })).body.result).toEqual(expect.objectContaining({ waiting_for_partner: true }));
  expect((await run(answerInvite, X, {}, { inviteId: askOf(X).id, action: 'accept' })).statusCode).toBe(400); // 16 + 11 < 40: hers
  (db.t('users').find((u: any) => u.id === X) as any).dob = '1997-01-01'; // her own birth date, corrected: 30
  expect((await run(answerInvite, X, {}, { inviteId: askOf(X).id, action: 'accept' })).statusCode).toBe(200); // Kiran's consent was for the old date
  expect(askOf(KID)).toBeTruthy(); // Kiran is asked again
  expect((await run(answerInvite, KID, {}, { inviteId: askOf(KID).id, action: 'accept' })).statusCode).toBe(200);
  expect(live()).toHaveLength(1);
});
