/**
 * Phase 5 security re-audit round 3 G2 (F-2b, 14 Dec 2026). F-2 made a pasted line for an account the organiser
 * doesn't know read `confirm` in an age-limited event — but an account that had already confirmed it fits this event
 * (sent or accepted a partner request, confirmed an ask, entered and withdrew) still counted as confirmed: its birth
 * date was read and its line read `add` (or `CANT_ADD` on a stale confirmation). That told the organiser this phone's
 * owner has acted in the event. Now, on the organiser's own paste, every unknown account reads the same `confirm` and
 * is asked on apply; a replay from a player's confirm still counts real confirmations (a pair of two unknown accounts
 * completes). The ask's words don't claim the birth date is private (for a shown one it isn't).
 * The re-auditor's probe (aud3ProbeF2) is the first test.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const PRIV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private DOB, 18 on the day
const SHOW = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // shows DOB, 18 on the day
const YOUNG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004'; // shows DOB, 16 on the day
const FRIEND = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005'; // shows DOB, 18 — the organiser follows them
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const phone = (id: string) => `+9198000000${id.slice(-2)}`;
const mkDb = (entryKind: 'singles' | 'doubles' = 'singles') => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false, phone: phone(ORG), discoverability: 'everyone' },
    { id: PRIV, name: 'Ravi', username: 'ravi', gender: 'male', dob: '2009-01-01', show_dob: false, phone: phone(PRIV), discoverability: 'everyone' },
    { id: SHOW, name: 'Sunil', username: 'sunil', gender: 'male', dob: '2009-01-01', show_dob: true, phone: phone(SHOW), discoverability: 'everyone' },
    { id: YOUNG, name: 'Yash', username: 'yash', gender: 'male', dob: '2010-06-01', show_dob: true, phone: phone(YOUNG), discoverability: 'everyone' },
    { id: FRIEND, name: 'Firoz', username: 'firoz', gender: 'male', dob: '2009-01-01', show_dob: true, phone: phone(FRIEND), discoverability: 'everyone' },
  ],
  tournaments: [{ id: EV, name: 'U-open', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category: { minAge: 17 } }, start_date: '2027-03-03', entry_kind: entryKind, fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null, entry_code: 'UO1' }],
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
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';
// eslint-disable-next-line import/first
import { dobPrint } from '../utils/eligibilityLock';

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
const confirmedBefore = (u: string, n: number) => db.t('tournament_invites').push({ id: `aaaaaaaa-aaaa-4aaa-8aaa-0000000000f${n}`, kind: 'eligibility', tournament_id: EV, user_id: u, team_id: null, role: null, options: { own: dobPrint(EV, u, (db.t('users').find((x: any) => x.id === u) as any)?.dob) }, invited_by: u, status: 'accepted' }); // round 8 B1: bound to her own date
const pendingAsk = (u: string) => db.t('tournament_invites').find((i: any) => i.kind === 'eligibility' && i.user_id === u && i.status === 'pending') as any;
beforeEach(() => (notifyUsers as jest.Mock).mockClear());

test('PROBE aud3 F-2: an unknown account that confirmed in this event before reads the same line as one that never did', async () => {
  db = mkDb();
  confirmedBefore(PRIV, 1);
  const r = await run(bulkEntries, ORG, { text: [line('A', PRIV), line('B', SHOW)].join('\n') });
  expect(shape(r.body.lines[0])).toEqual(shape(r.body.lines[1]));
  expect(r.body.lines[0].status).toBe('confirm');
});

test('a stale or under-age earlier confirmation reads `confirm` too — never CANT_ADD, never add', async () => {
  db = mkDb();
  confirmedBefore(YOUNG, 2); // shows 16 on the day: once "confirmed", the organiser's paste read it and refused
  confirmedBefore(SHOW, 3);
  const r = await run(bulkEntries, ORG, { text: [line('A', YOUNG), line('B', SHOW), line('C', PRIV)].join('\n') });
  const [y, s, p] = r.body.lines;
  expect(p.status).toBe('confirm');
  expect(shape(y)).toEqual(shape(p));
  expect(shape(s)).toEqual(shape(p));
});

test('applied, a confirmed-before unknown account is asked again (nothing entered on the organiser’s say); its confirm enters it', async () => {
  db = mkDb();
  confirmedBefore(PRIV, 1);
  const r = await run(bulkEntries, ORG, { text: line('A', PRIV), apply: true });
  expect([r.body.sent, r.body.added]).toEqual([1, 0]);
  expect(db.t('tournament_entries')).toHaveLength(0);
  const ok = await run(answerInvite, PRIV, {}, { inviteId: pendingAsk(PRIV).id, action: 'accept' });
  expect(ok.statusCode).toBe(200);
  expect(db.t('tournament_entries')).toHaveLength(1);
});

test('a replay still counts real confirmations: a pasted pair of two unknown accounts is entered once both confirm', async () => {
  db = mkDb('doubles');
  const r = await run(bulkEntries, ORG, { text: `A, ${phone(PRIV)}, B, ${phone(SHOW)}`, apply: true });
  expect(r.body.sent).toBe(1);
  const one = await run(answerInvite, PRIV, {}, { inviteId: pendingAsk(PRIV).id, action: 'accept' });
  expect(one.statusCode).toBe(200);
  expect(db.t('tournament_entries')).toHaveLength(0); // waiting for the partner
  const two = await run(answerInvite, SHOW, {}, { inviteId: pendingAsk(SHOW).id, action: 'accept' });
  expect(two.statusCode).toBe(200);
  expect(db.t('tournament_entries')).toHaveLength(1);
});

test('the ask’s words don’t say the birth date is private (a shown one isn’t)', async () => {
  db = mkDb();
  await run(bulkEntries, ORG, { text: line('B', SHOW), apply: true });
  const sent = JSON.stringify((notifyUsers as jest.Mock).mock.calls);
  expect(sent).toMatch(/confirm you fit/);
  expect(sent).not.toMatch(/private/);
});
