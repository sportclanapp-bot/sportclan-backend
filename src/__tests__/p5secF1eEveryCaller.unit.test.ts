/**
 * Phase 5 security F-1e (re-audit round 6 N1, 14 Dec 2026). `askToConfirmFit` answers what the asker is told when an
 * ask couldn't be sent (503 TRY_AGAIN after three missed rewrites; the invitation's own refusal, e.g. 403 BLOCKED) —
 * and every caller must pass it on instead of "sent" / CONFIRM_FIT. Round 6 found only the organiser's add tested: a
 * swallowed createInvite refusal, and late entry, the partner-request accept and team entry ignoring the answer, all
 * survived. One test per caller now (late entry, partner-request accept, team entry, replacement, the draw), each with
 * the ask failing — and each with it sent (CONFIRM_FIT, so the test is known to reach that ask) — and one for a
 * refused invitation (a block between the asker and the player: 403 BLOCKED, nothing made).
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private DOB
const PUB = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005'; // shows DOB
const P57 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000057'; // shows DOB
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const TEAM = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009';
const T2 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010';
const OUT = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000011';
const E_OUT = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000021';
const mkDb = (kind: string | null, over: Record<string, unknown> = {}) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: true },
    { id: KID, name: 'Kiran', username: 'kiran', gender: 'male', dob: '1990-03-04', show_dob: false },
    { id: PUB, name: 'Pavan', username: 'pavan', gender: 'male', dob: '1990-03-04', show_dob: true },
    { id: P57, name: 'Pim', username: 'p57', gender: 'male', dob: '1970-01-01', show_dob: true },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category: { minAge: 17 } }, start_date: '2027-03-03', entry_kind: kind, fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null, ...over }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: [],
  teams: [{ id: TEAM, name: 'Pavan XI', sport_id: 'sp', kind: null, deleted_at: null, captain_id: PUB, created_by: PUB }, { id: T2, name: 'Pim XI', sport_id: 'sp', kind: null, deleted_at: null, captain_id: P57, created_by: P57 }, { id: OUT, name: 'Gone', sport_id: 'sp', kind: 'entry', deleted_at: null }],
  team_members: [{ id: 'm1', team_id: TEAM, user_id: PUB, role: 'captain' }, { id: 'm2', team_id: TEAM, user_id: KID, role: 'player' }, { id: 'm3', team_id: T2, user_id: P57, role: 'captain' }],
  user_sport_profiles: [], follow_relationships: [], matches: [],
});
let db = mkDb(null);
/** the ask fails the way F-1e reports it (three missed rewrites), when set */
let fail = false;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/eligibilityLock', () => {
  const a = jest.requireActual('../utils/eligibilityLock');
  return { ...a, askToConfirmFit: jest.fn(async (...x: unknown[]) => (fail ? { status: 503, body: { error: 'That didn’t go through just now — try again.', code: 'TRY_AGAIN' } } : (a.askToConfirmFit as (...y: unknown[]) => unknown)(...x))) };
});
const blocked = new Set<string>();
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async (a: string, b: string) => blocked.has([a, b].sort().join('+'))), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/teamVisibility', () => ({ ...jest.requireActual('../utils/teamVisibility'), isTeamDisbanded: jest.fn(async () => false) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { answerPairInvite } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { createEntry, generateFixtures, replaceWithdrawnTeam } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { lateEntry } from '../controllers/lateEntry.controller';
// eslint-disable-next-line import/first
import { askToConfirmFit } from '../utils/eligibilityLock';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const TRY = { s: 503, code: 'TRY_AGAIN' };
const seen = (r: any) => ({ s: r.statusCode, code: r.body?.code });
/** each caller, set up to reach its ask; `both` runs it with the ask sent, then failing */
const both = async (setup: () => Promise<any> | any, act: () => Promise<any>) => {
  fail = false; await setup(); const sent = seen(await act());
  fail = true; await setup(); const failed = await act(); fail = false;
  return { sent, failed: seen(failed), body: failed.body };
};
beforeEach(() => { fail = false; blocked.clear(); });

test('team entry (entryRefusal): a captain entering a team whose private team-mate must confirm — a failed ask is told, not CONFIRM_FIT', async () => {
  const r = await both(() => { db = mkDb(null); }, () => run(createEntry, PUB, { team_id: TEAM }));
  expect(r.sent).toEqual({ s: 409, code: 'CONFIRM_FIT' });
  expect(r.failed).toEqual(TRY);
  expect(db.t('tournament_entries')).toHaveLength(0);
});

test('partner-request accept (partnerConfirms): the private inviter must confirm the pair — a failed ask is told', async () => {
  const INV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000041';
  // a request Kiran sent before her own check was recorded (e.g. from before the rule): she hasn't confirmed she fits
  const r = await both(() => { db = mkDb('doubles'); db.t('tournament_pair_invites').push({ id: INV, tournament_id: EV, inviter_id: KID, invitee_id: PUB, entry_id: null, status: 'pending', note: null, responded_at: null }); },
    () => run(answerPairInvite, PUB, {}, { id: EV, inviteId: INV, action: 'accept' }));
  expect(r.sent.code).toBe('PARTNER_CONFIRMS_FIT');
  expect(r.failed).toEqual(TRY);
  expect(db.t('tournament_entries')).toHaveLength(0);
});

test('late entry (latePlayers): a late pair with a private player — a failed ask is told, not "add them late again"', async () => {
  const r = await both(() => { db = mkDb('doubles', { fixtures_generated: true, status: 'ongoing' }); }, () => run(lateEntry, ORG, { user_ids: [KID, P57] }));
  expect(r.sent).toEqual({ s: 409, code: 'CONFIRM_FIT' });
  expect(r.failed).toEqual(TRY);
});

test('replacement (replaceWithdrawnTeam): a replacement pair with a private player — a failed ask is told', async () => {
  const setup = () => {
    db = mkDb('doubles', { format: 'league', status: 'ongoing', fixtures_generated: true });
    db.t('tournament_entries').push({ id: E_OUT, tournament_id: EV, team_id: OUT, status: 'withdrawn', group_label: null, seed: null });
    db.t('matches').push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000031', tournament_id: EV, team_a_id: OUT, team_b_id: T2, team_a_name: 'Gone', team_b_name: 'Pim XI', status: 'scheduled', score_summary: null, round: 1, group_label: null, voided_at: null });
  };
  const r = await both(setup, () => run(replaceWithdrawnTeam, ORG, { user_ids: [KID, P57] }, { id: EV, entryId: E_OUT }));
  expect(r.sent).toEqual({ s: 409, code: 'CONFIRM_FIT' });
  expect(r.failed).toEqual(TRY);
});

test('the draw (generateFixtures): a team with a private player who joined since — a failed ask is told, not "make the draw once they have"', async () => {
  const setup = () => {
    db = mkDb(null);
    db.t('tournament_entries').push({ id: 'e1', tournament_id: EV, team_id: TEAM, status: 'approved', seed: null, entered_at: '2026-01-01', group_label: null }, { id: 'e2', tournament_id: EV, team_id: T2, status: 'approved', seed: null, entered_at: '2026-01-02', group_label: null });
  };
  const r = await both(setup, () => run(generateFixtures, ORG));
  expect(r.sent).toEqual({ s: 409, code: 'CONFIRM_FIT' });
  expect(r.failed).toEqual(TRY);
  expect(db.t('matches')).toHaveLength(0);
});

test('a refused invitation (a block between the asker and the player): 403 BLOCKED, nothing made', async () => {
  db = mkDb('doubles');
  blocked.add([ORG, KID].sort().join('+'));
  const t = db.t('tournaments')[0] as any;
  const out = await (jest.requireActual('../utils/eligibilityLock') as { askToConfirmFit: typeof askToConfirmFit }).askToConfirmFit(t, [KID], ORG, { replay: 'players', user_ids: [KID, P57] }, [KID, P57].sort());
  expect(out).toMatchObject({ status: 403, body: { code: 'BLOCKED' } });
  expect(db.t('tournament_invites').filter((i: any) => i.kind === 'eligibility')).toHaveLength(0);
});
