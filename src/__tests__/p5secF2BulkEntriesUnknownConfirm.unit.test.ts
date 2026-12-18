/**
 * Phase 5 security re-audit F-2 (AUDIT_FIXES_2, 14 Dec 2026): in an age-limited event the bulk-entries preview read
 * `confirm` for an account with a private birth date and `add` for one that shows it — for an account the organiser
 * doesn't know, that told the profile's show-birthday setting (and, for a shown date, its verdict). Now in an
 * age-limited event a line for an account the organiser doesn't know always reads `confirm` and goes through the
 * confirm step: the player checks it themselves (a shown birth date just confirms) — an accept step, nothing removed.
 * Accounts the organiser knows are checked as before.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const PRIV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private DOB, 18 on the day
const SHOW = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // shows DOB, 18 on the day
const YOUNG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004'; // shows DOB, 16 on the day
const FRIEND = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005'; // shows DOB, 18 — the organiser follows them
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const phone = (id: string) => `+9198000000${id.slice(-2)}`;
const mkDb = (category: Record<string, unknown> = { minAge: 17 }) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false, phone: phone(ORG), discoverability: 'everyone' },
    { id: PRIV, name: 'Ravi', username: 'ravi', gender: 'male', dob: '2009-01-01', show_dob: false, phone: phone(PRIV), discoverability: 'everyone' },
    { id: SHOW, name: 'Sunil', username: 'sunil', gender: 'male', dob: '2009-01-01', show_dob: true, phone: phone(SHOW), discoverability: 'everyone' },
    { id: YOUNG, name: 'Yash', username: 'yash', gender: 'male', dob: '2010-06-01', show_dob: true, phone: phone(YOUNG), discoverability: 'everyone' },
    { id: FRIEND, name: 'Firoz', username: 'firoz', gender: 'male', dob: '2009-01-01', show_dob: true, phone: phone(FRIEND), discoverability: 'everyone' },
  ],
  tournaments: [{ id: EV, name: 'U-open', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category }, start_date: '2027-03-03', entry_kind: 'singles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null, entry_code: 'UO1' }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: [],
  teams: [], team_members: [], user_sport_profiles: [], user_blocks: [],
  follow_relationships: [{ id: 'f1', follower_id: ORG, following_id: FRIEND }],
});
let db = mkDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { bulkEntries } from '../controllers/bulkAdd.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const line = (name: string, id: string) => `${name}, ${phone(id)}`;
/** a line without what is only the paste itself */
const shape = (l: any) => { const { n, raw, team_name, ...rest } = l; void n; void raw; void team_name; return rest; };
const askOf = (u: string) => db.t('tournament_invites').find((i: any) => i.kind === 'eligibility' && i.user_id === u) as any;

test('PROBE aud2 F-2: unknown accounts in an age-limited event — private, shown, shown-and-under-age — read the same line: confirm', async () => {
  db = mkDb();
  const r = await run(bulkEntries, ORG, { text: [line('A', PRIV), line('B', SHOW), line('C', YOUNG)].join('\n') });
  const [p, s, y] = r.body.lines;
  expect(p.status).toBe('confirm');
  expect(shape(s)).toEqual(shape(p));
  expect(shape(y)).toEqual(shape(p));
});

test('applied, each is asked; their own check decides — shown under-age is told why (alone), shown over-age is entered', async () => {
  db = mkDb();
  const r = await run(bulkEntries, ORG, { text: [line('B', SHOW), line('C', YOUNG)].join('\n'), apply: true });
  expect(r.body.sent).toBe(2);
  expect(r.body.added).toBe(0);
  expect(db.t('tournament_entries')).toHaveLength(0);
  const no = await run(answerInvite, YOUNG, {}, { inviteId: askOf(YOUNG).id, action: 'accept' });
  expect(no.statusCode).toBe(400);
  expect(askOf(YOUNG).status).toBe('pending');
  const ok = await run(answerInvite, SHOW, {}, { inviteId: askOf(SHOW).id, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  expect(db.t('tournament_entries')).toHaveLength(1);
});

test('an account the organiser knows is checked as before (add); an event with no age limit adds unknown accounts as before', async () => {
  db = mkDb();
  const r = await run(bulkEntries, ORG, { text: line('F', FRIEND) });
  expect(r.body.lines[0].status).toBe('add');
  db = mkDb({ gender: 'men' });
  const g = await run(bulkEntries, ORG, { text: line('B', SHOW) });
  expect(g.body.lines[0].status).toBe('add');
});
