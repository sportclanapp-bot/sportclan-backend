/**
 * Phase 5 security, re-audit round 10 N10-5 (copy): a viewer the player blocked (or who blocked her) read "Vani confirms
 * they fit this event when it’s entered (their birth date is private)." although her date is shown to everyone else — a
 * false statement (harmless: he already sees "User not found"). The same claim was in the organiser's "Sent — …" notice,
 * also shown for an unknown account in a pasted list whose date is shown. Both are neutral now: they say who confirms,
 * never why — the same words whether the date is private, or shown but not read toward this one asker.
 */
import { fakeDb } from './helpers/fakeSupabase';

const C = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const V = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false), canManageTournament: jest.fn(async () => false), logAdminAction: jest.fn() }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === T && u === C) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
// eslint-disable-next-line import/first
import { entryCheck } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { confirmFitWords } from '../utils/tournamentSettings';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r); return r;
};
/** Captain C's entry check of his team with Vani on it, an under-30 event. */
const reason = async (show: boolean, blocked: boolean) => {
  db = fakeDb({
    users: [{ id: C, name: 'Cap', gender: 'male', dob: '2001-01-01', show_dob: true }, { id: V, name: 'Vani', gender: 'female', dob: '1990-01-01', show_dob: show }],
    user_blocks: blocked ? [{ id: 'b1', blocker_id: V, blocked_id: C }] : [],
    teams: [{ id: T, name: 'T', sport_id: 'sp', deleted_at: null }],
    team_members: [{ id: 'm1', team_id: T, user_id: C, role: 'captain' }, { id: 'm2', team_id: T, user_id: V, role: 'player' }],
    tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: 'zzzzzzzz-zzzz-4zzz-8zzz-000000000000', settings: { v: 1, category: { underAge: 30 } }, start_date: '2027-03-03', entry_kind: 'team', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
    tournament_entries: [], tournament_invites: [], user_sport_profiles: [],
  });
  const r = await run(entryCheck, C, { team_ids: [T] }, { id: EV });
  return `${r.body?.teams?.[0]?.code}:${r.body?.teams?.[0]?.reason}`;
};

test('a blocked viewer reads neutral words — no "their birth date is private" (her date is shown to others) — the same as a private date', async () => {
  const blocked = await reason(true, true);
  expect(blocked).toBe('CONFIRM_FIT:Vani confirms they fit this event when it’s entered.');
  expect(await reason(false, false)).toBe(blocked); // a private date: the same words
  expect(blocked).not.toMatch(/private/i);
});

test('the organiser\'s "Sent — …" notice says who confirms, not why', () => {
  expect(confirmFitWords(['Kiran'])).toBe('Sent — Kiran confirms they fit this event. They check it themselves.');
  expect(confirmFitWords(['Kiran', 'Pia'])).toBe('Sent — Kiran and Pia confirm they fit this event. They check it themselves.');
  expect(confirmFitWords(['Kiran'])).not.toMatch(/private/i);
});
