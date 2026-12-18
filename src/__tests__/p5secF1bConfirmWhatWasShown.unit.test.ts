/**
 * Phase 5 security re-audit round 3 G3 (F-1b, 14 Dec 2026). F-1 made the newest ask win, but the player's confirm
 * completed whatever the ask said at the moment she tapped, and any later asker overwrote it:
 *  1. the organiser swapped the partner after she opened "Confirm you fit Ev with Pim?" — her confirm entered Olu + Pat,
 *     a pair she wasn't shown;
 *  2. someone else's pair-only ask (a partner request's accept, a captain's team entry) replaced the organiser's
 *     waiting add, which then never completed — nobody was told;
 *  3. with the organiser in the pair, a replay that found his own confirmation lapsed asked nobody: the add stalled.
 * Now:
 *  1. each invitation as listed carries `seen` (a fingerprint of who asks and what it does); an accept that sends a
 *     different one — or none, for a request changed since it was sent — gets 409 INVITE_CHANGED ("This request
 *     changed — look at it again"), nothing is entered and the ask stays;
 *  2. a pair-only ask from someone else keeps the organiser's waiting add; a different organiser's add that replaces
 *     it tells the first organiser ("add again");
 *  3. a replay that needs the organiser's own check again tells him to add the pair again.
 * Nothing here states or hints an age.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const ORG2 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // private DOB 2009-01-01: 18 on 2027-03-03
const P24 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000024';
const P57 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000057';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const mkDb = (category: Record<string, unknown>, orgShowsDob = false) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: orgShowsDob },
    { id: ORG2, name: 'Ona', username: 'ona', gender: 'male', dob: '1985-01-01', show_dob: true },
    { id: OLD, name: 'Olu', username: 'olu', gender: 'male', dob: '2009-01-01', show_dob: false },
    { id: P24, name: 'Pat', username: 'p24', gender: 'male', dob: '2002-06-01', show_dob: true },
    { id: P57, name: 'Pim', username: 'p57', gender: 'male', dob: '1970-01-01', show_dob: true },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category }, start_date: '2027-03-03', entry_kind: 'doubles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: [],
  teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [],
});
let db = mkDb({ minAge: 17 });
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG || u === ORG2), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG || u === ORG2), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { addPlayersEntry } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { answerInvite, listMyInvites } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { askToConfirmFit } from '../utils/eligibilityLock';
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const asks = (u = OLD) => db.t('tournament_invites').filter((i: any) => i.kind === 'eligibility' && i.user_id === u && i.status === 'pending') as any[];
/** what the player's Invitations list shows her (her one eligibility ask) */
const shown = async (u = OLD) => (await run(listMyInvites, u)).body.invites.find((i: any) => i.kind === 'eligibility');
const accept = (seen: string | undefined, u = OLD) => run(answerInvite, u, seen === undefined ? {} : { seen }, { inviteId: asks(u)[0].id, action: 'accept' });
const entered = () => db.t('tournament_entries').map((e: any) => db.t('team_members').filter((m: any) => m.team_id === e.team_id)
  .map((m: any) => (db.t('users').find((u: any) => u.id === m.user_id) as any).name).sort().join('+'));
const told = (u: string) => (notifyUsers as jest.Mock).mock.calls.filter((c) => Array.isArray(c[0]) && c[0].includes(u)).map((c) => c[1]);
const AGES = /\b(18|24|57|16|\d\d years?)\b|older|younger|birth/;
beforeEach(() => (notifyUsers as jest.Mock).mockClear());

test('PROBE aud3 G3.1: the organiser swaps the partner after she opened the request — her confirm enters nothing; she looks again', async () => {
  db = mkDb({ pairAgeMin: 40 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const opened = await shown();
  expect(opened.partner.name).toBe('Pim');
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] }); // swapped while she looks
  const stale = await accept(opened.seen);
  expect(stale.statusCode).toBe(409);
  expect(stale.body).toEqual({ error: 'This request changed — look at it again.', code: 'INVITE_CHANGED' });
  expect(entered()).toEqual([]);
  expect(asks()).toHaveLength(1); // the ask stays
  const now = await shown();
  expect(now.partner.name).toBe('Pat');
  expect(now.seen).not.toBe(opened.seen);
  const ok = await accept(now.seen);
  expect(ok.statusCode).toBe(200);
  expect(entered()).toEqual(['Olu+Pat']);
});

test('a request changed since it was sent can’t be accepted blind (no `seen`: a notice tap, an older app); an unchanged one can', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] });
  expect((await accept(undefined)).statusCode).toBe(409);
  expect(entered()).toEqual([]);
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] });
  expect((await accept(undefined)).statusCode).toBe(200);
  expect(entered()).toEqual(['Olu+Pat']);
});

test('someone else’s pair-only ask (a partner request, a captain’s entry) leaves the organiser’s waiting add intact', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] });
  const before = { ...asks()[0], options: { ...asks()[0].options } };
  await askToConfirmFit(db.t('tournaments')[0] as any, [OLD], P57, undefined, [OLD, P57].sort()); // P57's own ask, pair only
  expect(asks()).toHaveLength(1);
  expect(asks()[0].invited_by).toBe(ORG);
  expect(asks()[0].options).toEqual(before.options);
  const ok = await accept((await shown()).seen);
  expect(ok.statusCode).toBe(200);
  expect(entered()).toEqual(['Olu+Pat']);
});

test('another organiser’s add replacing a waiting add tells the first organiser to add again (no ages)', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  await run(addPlayersEntry, ORG2, { user_ids: [OLD, P24] });
  const notes = told(ORG);
  expect(notes).toHaveLength(1);
  expect(notes[0].body).toMatch(/add .* again/i);
  expect(JSON.stringify(notes)).not.toMatch(AGES);
  expect(asks()[0].invited_by).toBe(ORG2); // the newest add is the one she confirms (and is shown)
});

test('organiser in the pair: a replay that needs his own check again tells him to add the pair again — and his re-add completes it', async () => {
  db = mkDb({ pairAgeMin: 40 }); // the organiser's birth date is private too
  const a = await run(addPlayersEntry, ORG, { user_ids: [ORG, OLD] });
  expect(a.body.confirm_fit).toBe(true);
  (db.t('users').find((u: any) => u.id === OLD) as any).dob = '2008-12-01'; // she corrects her own birth date: his pair record lapses
  (notifyUsers as jest.Mock).mockClear();
  const r = await accept((await shown()).seen);
  expect(r.statusCode).toBe(200);
  expect(entered()).toEqual([]);
  const notes = told(ORG);
  expect(notes.map((n) => n.body).join(' ')).toMatch(/add the pair again/i);
  expect(JSON.stringify(notes)).not.toMatch(AGES);
  const again = await run(addPlayersEntry, ORG, { user_ids: [ORG, OLD] });
  expect(again.statusCode).toBe(200);
  expect(entered()).toEqual(['Olu+Org']);
});
