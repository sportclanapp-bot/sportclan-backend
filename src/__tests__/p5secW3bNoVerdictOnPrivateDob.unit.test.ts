/**
 * Phase 5 security SEC-W-3b (audit B1, 13 Dec 2026). SEC-W-3 locked the age / birth-date / gender limits, but a private
 * date of birth could still be read by bisection (the auditor's probes A and B, kept below as the first two tests):
 *  A. move the START DATE, not the limit — ages are on the start date and it could still change after the lock;
 *  B. ask from a second account — a non-organiser's partner invite read the verdict and never locked anything;
 *  C. one yes / no per event, and events are free.
 * Now a check run by anyone but the player never reads a verdict off that player's private birth date: the player is
 * asked to confirm they fit (a tournament_invites row of kind 'eligibility'), the one acting sees the same "Sent —
 * <name> confirms they fit this event" whatever the birth date is, and the player's own check runs when they act — its
 * refusal to them alone. The age reference date is frozen with the limits.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private DOB 2010-03-04: 16 on 2027-03-03, 17 on 2027-03-04
const OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // private DOB 2009-01-01: 18 on 2027-03-03
const PUP = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004'; // the organiser's second account (not an organiser)
const PUB = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005'; // shows DOB 2010-03-04
const MATE = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006'; // a team-mate of PUB's, private DOB (who? KID or OLD — set per test)
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const TEAM = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009';
const users = (mateDob = '2010-03-04') => [
  { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false },
  { id: KID, name: 'Kiran', username: 'kiran', gender: 'male', dob: '2010-03-04', show_dob: false },
  { id: OLD, name: 'Kiran', username: 'kiran2', gender: 'male', dob: '2009-01-01', show_dob: false },
  { id: PUP, name: 'Pup', username: 'pup', gender: 'male', dob: '1990-01-01', show_dob: true },
  { id: PUB, name: 'Pavan', username: 'pavan', gender: 'male', dob: '2010-03-04', show_dob: true },
  { id: MATE, name: 'Mohan', username: 'mohan', gender: 'male', dob: mateDob, show_dob: false },
];
const mkDb = (settings: Record<string, unknown>, kind: string | null, start: string, extra: { entries?: Array<Record<string, unknown>>; mateDob?: string; events?: number } = {}) => fakeDb({
  users: users(extra.mateDob),
  tournaments: Array.from({ length: extra.events ?? 1 }, (_, i) => ({ id: i === 0 ? EV : `aaaaaaaa-aaaa-4aaa-8aaa-1${String(i).padStart(11, '0')}`, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: JSON.parse(JSON.stringify(settings)), start_date: start, entry_kind: kind, fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null })),
  tournament_entries: extra.entries ?? [],
  tournament_invites: [], tournament_pair_invites: [],
  teams: [{ id: TEAM, name: 'Pavan XI', sport_id: 'sp', kind: null, deleted_at: null }],
  team_members: [{ id: 'm1', team_id: TEAM, user_id: PUB, role: 'captain' }, { id: 'm2', team_id: TEAM, user_id: MATE, role: 'player' }],
  user_sport_profiles: [], follow_relationships: [],
});
let db = mkDb({ v: 1, category: { minAge: 17 } }, 'singles', '2027-03-03');
const mockNotify = jest.fn();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: (...a: unknown[]) => mockNotify(...a), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { addPlayersEntry, createPairInvite, answerPairInvite } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { updateTournament, createEntry } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { fitsCategory } from '../utils/categoryPrizes';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const ev = (id = EV) => db.t('tournaments').find((t) => t.id === id)! as { settings: Record<string, unknown>; start_date: string };
const entries = (id = EV) => db.t('tournament_entries').filter((e: any) => e.tournament_id === id);
const fitAsks = (user: string) => db.t('tournament_invites').filter((i: any) => i.kind === 'eligibility' && i.user_id === user);
/** what the one acting sees, with the player's id put aside (two players, the same name) */
const seen = (r: any, id: string) => JSON.stringify({ s: r.statusCode, b: r.body }).split(id).join('<player>');
beforeEach(() => mockNotify.mockClear());

test('PROBE A (start date): the organiser’s answers about a private DOB don’t change when the start date moves a day', async () => {
  db = mkDb({ v: 1, category: { minAge: 17 } }, 'singles', '2027-03-03');
  const a = await run(addPlayersEntry, ORG, { user_ids: [KID] });
  const move = await run(updateTournament, ORG, { start_date: '2027-03-04' });
  const b = await run(addPlayersEntry, ORG, { user_ids: [KID] });
  expect(a.statusCode).toBe(200);
  expect(a.body).toEqual(expect.objectContaining({ invited: true, entry: null, confirm_fit: true }));
  expect(a.body.notice).toMatch(/^Sent — Kiran confirms they fit this event/);
  expect(move.statusCode).toBe(200);
  expect(seen(b, KID)).toBe(seen(a, KID)); // the same answer: nothing read off her birthday
  expect(entries()).toHaveLength(0);
  expect(fitAsks(KID)).toHaveLength(1); // asked once (asking again sends nothing twice)
});

test('the age reference date is frozen with the limits: a start date moved after the lock moves no age limit', async () => {
  // an entry exists → locked; a player who SHOWS their birth date (2010-03-04) is 16 on 2027-03-03, 17 on 2027-03-04
  db = mkDb({ v: 1, category: { minAge: 17 } }, 'singles', '2027-03-03', { entries: [{ id: 'e1', tournament_id: EV, team_id: 'tx', status: 'approved' }] });
  const before = await run(addPlayersEntry, ORG, { user_ids: [PUB] });
  expect(before.statusCode).toBe(400);
  const move = await run(updateTournament, ORG, { start_date: '2027-03-04' });
  expect(move.statusCode).toBe(200);
  expect(ev().start_date).toBe('2027-03-04');
  expect(ev().settings.eligibilityAgeOn).toBe('2027-03-03');
  const after = await run(addPlayersEntry, ORG, { user_ids: [PUB] });
  expect(after.statusCode).toBe(400); // still counted on 3 March
  expect(entries()).toHaveLength(1);
});

test('PROBE B (second account): a non-organiser’s partner invite reads no verdict — the same for an under- and an over-age partner', async () => {
  db = mkDb({ v: 1, category: { minAge: 17 } }, 'doubles', '2027-03-03');
  const under = await run(createPairInvite, PUP, { invitee_id: KID });
  db = mkDb({ v: 1, category: { minAge: 17 } }, 'doubles', '2027-03-03');
  const over = await run(createPairInvite, PUP, { invitee_id: OLD });
  expect(under.statusCode).toBe(200);
  expect(over.statusCode).toBe(200);
  expect(Object.keys(under.body.invite).sort()).toEqual(Object.keys(over.body.invite).sort());
});

test('the partner’s own check runs when they accept, and its reason goes to them alone', async () => {
  db = mkDb({ v: 1, category: { minAge: 17 } }, 'doubles', '2027-03-03');
  const inv = await run(createPairInvite, PUP, { invitee_id: KID });
  const acc = await run(answerPairInvite, KID, {}, { id: EV, inviteId: inv.body.invite.id, action: 'accept' });
  expect(acc.statusCode).toBe(400);
  expect(acc.body.error).toMatch(/Kiran is under the age limit/); // her own birth date: the rule named, to her
  expect(entries()).toHaveLength(0);
  db = mkDb({ v: 1, category: { minAge: 17 } }, 'doubles', '2027-03-03');
  const inv2 = await run(createPairInvite, PUP, { invitee_id: OLD });
  const acc2 = await run(answerPairInvite, OLD, {}, { id: EV, inviteId: inv2.body.invite.id, action: 'accept' });
  expect(acc2.statusCode).toBe(200);
  expect(entries()).toHaveLength(1);
});

test('C (many events): across events with every age limit the organiser’s answers are the same for both players', async () => {
  const limits = [12, 14, 15, 16, 17, 18, 19, 21];
  db = mkDb({ v: 1, category: {} }, 'singles', '2027-03-03', { events: limits.length });
  const ids = db.t('tournaments').map((t: any) => t.id as string);
  ids.forEach((id, i) => { ev(id).settings = { v: 1, category: { minAge: limits[i] } }; });
  for (const id of ids) {
    const u = await run(addPlayersEntry, ORG, { user_ids: [KID] }, { id });
    const o = await run(addPlayersEntry, ORG, { user_ids: [OLD] }, { id });
    expect(seen(u, KID)).toBe(seen(o, OLD));
  }
  expect(db.t('tournament_entries')).toHaveLength(0);
});

test('the confirm step: an under-age player is told why (alone); an over-age one confirms and the entry is made', async () => {
  db = mkDb({ v: 1, category: { minAge: 17 } }, 'singles', '2027-03-03');
  await run(addPlayersEntry, ORG, { user_ids: [KID] });
  const ask = fitAsks(KID)[0] as { id: string };
  mockNotify.mockClear();
  const no = await run(answerInvite, KID, {}, { inviteId: ask.id, action: 'accept' });
  expect(no.statusCode).toBe(400);
  expect(no.body.error).toMatch(/under the age limit/);
  expect((fitAsks(KID)[0] as { status: string }).status).toBe('pending'); // the organiser sees nothing new
  expect(mockNotify).not.toHaveBeenCalled();
  expect(entries()).toHaveLength(0);
  await run(addPlayersEntry, ORG, { user_ids: [OLD] });
  const ok = await run(answerInvite, OLD, {}, { inviteId: (fitAsks(OLD)[0] as { id: string }).id, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  expect(entries()).toHaveLength(1);
  expect((fitAsks(OLD)[0] as { status: string }).status).toBe('accepted');
});

test('a team event: a captain entering their team reads no verdict on a team-mate’s private DOB (the same for both)', async () => {
  db = mkDb({ v: 1, category: { minAge: 17 } }, null, '2027-03-03', { mateDob: '2010-03-04' });
  (db.t('users').find((u: any) => u.id === PUB) as any).dob = '2000-01-01';
  const under = await run(createEntry, PUB, { team_id: TEAM });
  db = mkDb({ v: 1, category: { minAge: 17 } }, null, '2027-03-03', { mateDob: '2009-01-01' });
  (db.t('users').find((u: any) => u.id === PUB) as any).dob = '2000-01-01';
  const over = await run(createEntry, PUB, { team_id: TEAM });
  expect(under.statusCode).toBe(409);
  expect(under.body.code).toBe('CONFIRM_FIT');
  expect(JSON.stringify(under.body)).toBe(JSON.stringify(over.body));
  expect(fitAsks(MATE)).toHaveLength(1);
});

test('a team-mate asked to confirm: their own check — under age, told why and nothing recorded; over age, confirmed, and the team enters', async () => {
  db = mkDb({ v: 1, category: { minAge: 17 } }, null, '2027-03-03', { mateDob: '2010-03-04' });
  (db.t('users').find((u: any) => u.id === PUB) as any).dob = '2000-01-01';
  await run(createEntry, PUB, { team_id: TEAM });
  const no = await run(answerInvite, MATE, {}, { inviteId: (fitAsks(MATE)[0] as { id: string }).id, action: 'accept' });
  expect(no.statusCode).toBe(400);
  expect(no.body.error).toMatch(/Mohan is under the age limit/);
  expect((fitAsks(MATE)[0] as { status: string }).status).toBe('pending');
  expect((await run(createEntry, PUB, { team_id: TEAM })).body.code).toBe('CONFIRM_FIT'); // still waiting, as before
  db = mkDb({ v: 1, category: { minAge: 17 } }, null, '2027-03-03', { mateDob: '2009-01-01' });
  (db.t('users').find((u: any) => u.id === PUB) as any).dob = '2000-01-01';
  await run(createEntry, PUB, { team_id: TEAM });
  const ok = await run(answerInvite, MATE, {}, { inviteId: (fitAsks(MATE)[0] as { id: string }).id, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  expect((fitAsks(MATE)[0] as { status: string }).status).toBe('accepted');
  const again = await run(createEntry, PUB, { team_id: TEAM });
  expect(again.statusCode).toBe(200);
  expect(entries()).toHaveLength(1);
});

test('prize suggestions never read a private birth date (an age prize isn’t suggested for it, whatever it is)', () => {
  const on = new Date('2027-03-03');
  const c = (dob: string, priv: boolean) => ({ team_id: 't', name: 'K', rank: 1, withdrawn: false, rating: null, players: [{ name: 'K', dob, ageUnchecked: priv }] });
  expect(fitsCategory({ underAge: 17 }, c('2010-03-04', true), on)).toBe(false);
  expect(fitsCategory({ underAge: 17 }, c('2001-01-01', true), on)).toBe(false);
  expect(fitsCategory({ underAge: 17 }, c('2010-03-04', false), on)).toBe(true);
});
