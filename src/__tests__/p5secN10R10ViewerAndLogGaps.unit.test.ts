/**
 * Phase 5 security, re-audit round 10 N10-2 — tests for the auditor's five surviving mutants (the code was right, the
 * tests didn't hold it):
 *  - N1-m1 / N1-m3: a FAILED read of the "I'm 18 now" log (`parental_consent_events`) must keep the limits — in
 *    `consentState` (one person) and in `limitedAmong` (many). A failed read is "no step", never "a step".
 *  - N4-m2: `confirmFit` decides the partner's privacy toward HER and toward the ASKER (the organiser): a partner who
 *    shows her date but blocked the asker is private on that confirm.
 *  - N4-m3: `playersRefusal` on a replay (actor = the one who accepted, viewer = the organiser who asked): a player who
 *    blocked the organiser is private on the replay too.
 *  - N4-m4: a tie order replayed from a confirm (actor ≠ setter): a player who blocked the SETTER stays private.
 * Each test fails on its mutant (round-10 log), passes on the code.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private date, 16 on 2027-03-03
const PIA = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // SHOWS her date (16 on 2027-03-03)
const CAP = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const M = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000020';
const TA = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010';
const TB = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000011';
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
// the organiser's add across a block is refused up front (403) — these tests are about what the PRIVACY check does once
// a block lands after the add, so the add's own block gate is opened here (dobPrivacyFor reads user_blocks itself)
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { clearConsentCache, consentState, limitedAmong, adultStepPrint } from '../utils/parentalConsent';
// eslint-disable-next-line import/first
import { addPlayersEntry } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit } from '../controllers/tieLineup.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
/** a read of `table` that fails (the query chain answers an error) */
const failReadsOf = (table: string) => {
  const broken: any = { select: () => broken, in: () => broken, eq: () => broken, is: () => broken, order: () => broken, range: () => broken, limit: () => broken, maybeSingle: () => broken, then: (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: null, error: { code: 'XX000', message: 'read failed' } })) };
  const from = db.client.from; (db.client as any).from = (t: string) => (t === table ? broken : from(t));
};

describe('N1-m1 / N1-m3: a failed read of the "I\'m 18 now" log keeps the limits', () => {
  beforeEach(() => { process.env.PARENT_APPROVAL_ENFORCED = 'on'; clearConsentCache(); jest.useFakeTimers().setSystemTime(new Date('2027-01-10T06:00:00Z')); });
  afterEach(() => { jest.useRealTimers(); delete process.env.PARENT_APPROVAL_ENFORCED; });
  // turned 18 on SportClan (signed up at 16); her step is bound to the date she has now — it lifts the limits
  const seed = () => { db = fakeDb({ users: [{ id: KID, name: 'K', dob: '2008-12-20', show_dob: false, deleted_at: null, created_at: '2025-06-01T10:00:00Z' }], parental_consents: [], parental_consent_events: [{ child_id: KID, action: 'adult_confirmed', adult_confirmed: true, method: adultStepPrint(KID, '2008-12-20') }], user_blocks: [] }); };

  test('control: the log read works — her step counts (both reads)', async () => {
    seed();
    expect((await consentState(KID)).limited).toBe(false);
    expect([...(await limitedAmong([KID]))]).toEqual([]);
  });
  test('consentState: the log read fails → limited (not "confirmed")', async () => {
    seed(); failReadsOf('parental_consent_events');
    expect((await consentState(KID)).limited).toBe(true);
  });
  test('limitedAmong: the log read fails → limited (not "confirmed")', async () => {
    seed(); failReadsOf('parental_consent_events');
    expect([...(await limitedAmong([KID]))]).toEqual([KID]);
  });
});

/** An organiser (not playing) adds the pair Kiran (private) + Pia (shows her date) to a pairs-40+ event (16 + 16). */
const pairWorld = () => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false },
    { id: KID, name: 'Kiran', username: 'kiran', gender: 'female', dob: '2010-03-04', show_dob: false },
    { id: PIA, name: 'Pia', username: 'pia', gender: 'female', dob: '2010-03-04', show_dob: true },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category: { pairAgeMin: 40 } }, start_date: '2027-03-03', entry_kind: 'doubles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: [], user_blocks: [],
  teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [],
});
const kiranAccepts = async (piaBlockedOrg: boolean) => {
  db = pairWorld();
  if (piaBlockedOrg) db.t('user_blocks').push({ id: 'b1', blocker_id: PIA, blocked_id: ORG });
  const add = await run(addPlayersEntry, ORG, { user_ids: [KID, PIA] });
  const ask = db.t('tournament_invites').find((i: any) => i.kind === 'eligibility' && i.user_id === KID && i.status === 'pending') as any;
  const seenAdd = `${add.statusCode}:${add.body?.confirm_fit ? 'confirm_fit' : add.body?.code ?? 'entry'}`;
  if (!ask) return { seenAdd, accept: 'no ask', entries: db.t('tournament_entries').length };
  const r = await run(answerInvite, KID, {}, { inviteId: ask.id, action: 'accept' });
  return { seenAdd, accept: `${r.statusCode}:${r.body?.code ?? (r.body?.result?.waiting_for_partner ? 'waiting_for_partner' : r.body?.result?.confirmed ? 'confirmed' : JSON.stringify(r.body))}`, entries: db.t('tournament_entries').length };
};

test('N4-m2 + N4-m3: Kiran confirms a pair whose partner blocked the ASKER — the partner is private on her confirm and on the organiser\'s replay', async () => {
  const blocked = await kiranAccepts(true);
  // Pia is private toward the organiser (her block): both are asked, and Kiran's confirm reads only her own date — her
  // check passes alone and the entry waits for Pia (her date is not read toward the asker: not in confirmFit (N4-m2),
  // not in the replay of his add, where he is the viewer and Kiran the actor (N4-m3))
  expect(blocked).toEqual({ seenAdd: '200:confirm_fit', accept: '200:waiting_for_partner', entries: 0 });
  expect(db.t('tournament_invites').filter((i: any) => i.kind === 'eligibility' && i.user_id === PIA && i.status === 'pending')).toHaveLength(1);
  // control (kept): no block — Pia's shown date is read toward both: the pair is under 40, Kiran is told (to her alone)
  const open = await kiranAccepts(false);
  expect(open.accept).toBe('400:CATEGORY');
  expect(open.entries).toBe(0);
});

/** Captain Cap sets a "pairs 20+" doubles of Kiran (private) and Pia (shows her date, 16 + 16 = 32 ≥ 20). */
const tieWorld = () => fakeDb({
  teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
  team_members: [CAP, KID, PIA].map((u, i) => ({ id: `m${i}`, team_id: TA, user_id: u })),
  users: [
    { id: CAP, name: 'Cap', username: 'cap', dob: '1990-01-01', show_dob: true },
    { id: KID, name: 'Kiran', username: 'kiran', dob: '2010-03-04', show_dob: false },
    { id: PIA, name: 'Pia', username: 'pia', dob: '2010-03-04', show_dob: true },
  ],
  user_blocks: [], match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
  matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 20 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
});

test('N4-m4: a tie order replayed from Kiran\'s confirm (actor ≠ setter) — Pia, who blocked the setter, stays private: nothing is saved off her date', async () => {
  db = tieWorld();
  db.t('user_blocks').push({ id: 'b1', blocker_id: PIA, blocked_id: CAP });
  const set = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [KID, PIA] } }, { id: M });
  expect(set.body).toEqual(expect.objectContaining({ confirm_fit: true, saved: false }));
  const asks = (u: string) => db.t('tie_fit_asks').filter((a: any) => a.user_id === u && a.status === 'pending') as any[];
  expect([asks(KID).length, asks(PIA).length]).toEqual([1, 1]); // both asked (Pia: private toward the setter)
  const r = await run(answerTieFit, KID, {}, { id: M, askId: asks(KID)[0].id, action: 'accept' });
  expect(r.statusCode).toBe(200);
  expect(r.body?.waiting_for_partner).toBe(true); // Pia confirms herself — her date wasn't read toward the setter
  expect(db.t('match_participants')).toHaveLength(0);
  expect(asks(PIA)).toHaveLength(1);
  // control (kept): no block — Pia's shown date is read: only Kiran is asked, and her confirm saves the order
  db = tieWorld();
  await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [KID, PIA] } }, { id: M });
  expect([asks(KID).length, asks(PIA).length]).toEqual([1, 0]);
  const ok = await run(answerTieFit, KID, {}, { id: M, askId: asks(KID)[0].id, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  expect(db.t('match_participants')).toHaveLength(2);
});
