/**
 * Phase 5 security SEC-W-3c (re-audit AUDIT_FIXES_2 B1-a, 14 Dec 2026). SEC-W-3b let a player confirm they fit on their
 * own (`confirmFit` checked them alone), and from then on every later check by anyone read their private birth date —
 * including a pair's combined-age rule. So an organiser (or a second account) paired her with puppets of chosen ages and
 * read the pair-age yes / no: 16 + 23 < 40 ≤ 16 + 24 — her age on the frozen date.
 * Now a combined-age rule is checked only for a pair its private players have confirmed themselves: a confirmation is
 * for THAT pair (`options.pair`); anyone else's check of another pair asks her again (the same answer whatever her
 * age), and her confirm runs the pair's check as her own — its refusal to her alone.
 * The re-auditor's probes (aud2ProbeB1: organiser puppets; a second account's partner invite) are the first tests.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private DOB 2010-03-04: 16 on 2027-03-03
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const P23 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000023'; // a puppet that SHOWS its DOB: 23 on 2027-03-03
const P24 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000024'; // a puppet that SHOWS its DOB: 24 on 2027-03-03
const P57 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000057'; // a puppet that SHOWS its DOB: 57
const T23 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000123'; // P23's team (P23 captain, KID added without her say)
const T24 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000124';
const mkDb = (kind: string | null, extra: { invites?: Array<Record<string, unknown>> } = {}) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false },
    { id: KID, name: 'Kiran', username: 'kiran', gender: 'male', dob: '2010-03-04', show_dob: false },
    { id: P23, name: 'Pup', username: 'p23', gender: 'male', dob: '2003-06-01', show_dob: true },
    { id: P24, name: 'Pup', username: 'p24', gender: 'male', dob: '2002-06-01', show_dob: true },
    { id: P57, name: 'Pup', username: 'p57', gender: 'male', dob: '1970-01-01', show_dob: true },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category: { pairAgeMin: 40 } }, start_date: '2027-03-03', entry_kind: kind, fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_pair_invites: [],
  tournament_invites: extra.invites ?? [],
  teams: [{ id: T23, name: 'Pups', sport_id: 'sp', kind: null, deleted_at: null }, { id: T24, name: 'Pups', sport_id: 'sp', kind: null, deleted_at: null }],
  team_members: [
    { id: 'm1', team_id: T23, user_id: P23, role: 'captain' }, { id: 'm2', team_id: T23, user_id: KID, role: 'player' },
    { id: 'm3', team_id: T24, user_id: P24, role: 'captain' }, { id: 'm4', team_id: T24, user_id: KID, role: 'player' },
  ],
  user_sport_profiles: [], follow_relationships: [],
});
let db = mkDb('doubles');
const mockNotify = jest.fn();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: (...a: unknown[]) => mockNotify(...a), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { addPlayersEntry, createPairInvite } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { createEntry, entryCheck } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { answerInvite, listMyInvites } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { dobPrint } from '../utils/eligibilityLock';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const entries = () => db.t('tournament_entries').filter((e: any) => e.tournament_id === EV);
const fitAsks = (user: string) => db.t('tournament_invites').filter((i: any) => i.kind === 'eligibility' && i.user_id === user) as any[];
/** what the one acting sees, with the puppet's id put aside (the two puppets have the same name) */
const seen = (r: any) => JSON.stringify({ s: r.statusCode, b: r.body }).split(P23).join('<pup>').split(P24).join('<pup>').split(T23).join('<team>').split(T24).join('<team>');
/** Kiran confirmed she fits once already — on her own, with a 57-year-old (the probe's first step, done for real) */
const confirmedOnce = async (kind: string | null) => {
  if (kind === null) { // a team event: her own confirm of an earlier ask, on her own (SEC-W-3b's accepted row)
    db = mkDb(kind, { invites: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1', kind: 'eligibility', tournament_id: EV, user_id: KID, team_id: null, role: null, options: { own: dobPrint(EV, KID, '2010-03-04') }, invited_by: ORG, status: 'accepted' }] }); // round 8 B1: bound to her own date
    return;
  }
  db = mkDb(kind);
  const first = await run(addPlayersEntry, ORG, { user_ids: [KID, P57] });
  expect(first.body?.confirm_fit).toBe(true);
  const acc = await run(answerInvite, KID, {}, { inviteId: fitAsks(KID)[0].id, action: 'accept' });
  expect(acc.statusCode).toBe(200);
  for (const e of entries()) (e as any).status = 'withdrawn'; // the organiser withdraws that entry
  mockNotify.mockClear();
};
beforeEach(() => mockNotify.mockClear());

test('PROBE aud2 B1-a (organiser + puppets): once she has confirmed, pairing her with a 23- or a 24-year-old gets the same answer — nothing entered', async () => {
  await confirmedOnce('doubles');
  const a23 = await run(addPlayersEntry, ORG, { user_ids: [KID, P23] });
  const n23 = entries().filter((e: any) => e.status !== 'withdrawn').length;
  await confirmedOnce('doubles');
  const a24 = await run(addPlayersEntry, ORG, { user_ids: [KID, P24] });
  const n24 = entries().filter((e: any) => e.status !== 'withdrawn').length;
  expect(seen(a23)).toBe(seen(a24));
  expect(a23.statusCode).toBe(200);
  expect(a23.body).toEqual(expect.objectContaining({ confirm_fit: true, entry: null }));
  expect([n23, n24]).toEqual([0, 0]);
  expect(fitAsks(KID).filter((i) => i.status === 'pending')).toHaveLength(1); // she is asked about THIS pair
});

test('PROBE aud2 B1-a (second account): a puppet’s partner invite reads no pair-age verdict on her — the same for 23 and 24', async () => {
  await confirmedOnce('doubles');
  const i23 = await run(createPairInvite, P23, { invitee_id: KID });
  await confirmedOnce('doubles');
  const i24 = await run(createPairInvite, P24, { invitee_id: KID });
  expect(i23.statusCode).toBe(200);
  expect(i24.statusCode).toBe(200);
  expect(Object.keys(i23.body).sort()).toEqual(Object.keys(i24.body).sort());
  expect(i23.body.error ?? null).toBeNull();
});

test('a team of two (captain + a private team-mate he added): entering it and the entry check give the same answer for 23 and 24', async () => {
  await confirmedOnce(null);
  const e23 = await run(createEntry, P23, { team_id: T23 });
  const c23 = await run(entryCheck, P23, { team_ids: [T23] });
  await confirmedOnce(null);
  const e24 = await run(createEntry, P24, { team_id: T24 });
  const c24 = await run(entryCheck, P24, { team_ids: [T24] });
  expect(e23.statusCode).toBe(409);
  expect(e23.body.code).toBe('CONFIRM_FIT');
  expect(seen(e23)).toBe(seen(e24));
  expect(seen(c23)).toBe(seen(c24));
  expect(c23.body.teams[0].code).toBe('CONFIRM_FIT');
});

test('her confirm of a pair runs the pair’s check as her own: under it, told why (alone), nothing recorded or entered; over it, entered', async () => {
  await confirmedOnce('doubles');
  await run(addPlayersEntry, ORG, { user_ids: [KID, P23] });
  const ask = fitAsks(KID).find((i) => i.status === 'pending');
  expect(ask.options.pair).toEqual([KID, P23].sort());
  mockNotify.mockClear(); // (her own invitation's notice)
  const no = await run(answerInvite, KID, {}, { inviteId: ask.id, action: 'accept' });
  expect(no.statusCode).toBe(400);
  expect(no.body.error).toMatch(/Kiran and Pup/);
  expect(no.body.error).not.toMatch(/add up|\b(16|23|39)\b/); // no ages, no sum (the rule's own 40+ may be named)
  expect(fitAsks(KID).find((i) => i.id === ask.id).status).toBe('pending');
  expect(mockNotify).not.toHaveBeenCalled(); // nobody hears of it
  expect(entries().filter((e: any) => e.status !== 'withdrawn')).toHaveLength(0);
  await confirmedOnce('doubles');
  await run(addPlayersEntry, ORG, { user_ids: [KID, P24] });
  const ok = await run(answerInvite, KID, {}, { inviteId: fitAsks(KID).find((i) => i.status === 'pending').id, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  expect(entries().filter((e: any) => e.status !== 'withdrawn')).toHaveLength(1);
});

test('a team-mate’s confirm (no replay) checks the pair as theirs, and their invitation names the partner', async () => {
  await confirmedOnce(null);
  await run(createEntry, P23, { team_id: T23 });
  const mine = await run(listMyInvites, KID, {}, {});
  const fit = mine.body.invites.find((i: any) => i.kind === 'eligibility');
  expect(fit.partner).toEqual({ id: P23, name: 'Pup' });
  const no = await run(answerInvite, KID, {}, { inviteId: fit.id, action: 'accept' });
  expect(no.statusCode).toBe(400);
  expect((await run(createEntry, P23, { team_id: T23 })).body.code).toBe('CONFIRM_FIT'); // still asked; never entered
  expect(entries().filter((e: any) => e.status !== 'withdrawn')).toHaveLength(0);
});

test('a team-mate who confirms the pair (it fits) is recorded for it: the captain’s next entry goes in, not asked again', async () => {
  await confirmedOnce(null);
  await run(createEntry, P24, { team_id: T24 }); // 24 + 16 ≥ 40
  const ask = fitAsks(KID).find((i) => i.status === 'pending');
  expect((await run(answerInvite, KID, {}, { inviteId: ask.id, action: 'accept' })).statusCode).toBe(200);
  const again = await run(createEntry, P24, { team_id: T24 });
  expect(again.statusCode).toBe(200);
  expect(entries().filter((e: any) => e.status !== 'withdrawn')).toHaveLength(1);
});
