/**
 * Phase 5 security F-2c (re-audit round 4 N1, 14 Dec 2026). F-2b made every account the organiser doesn't know read
 * `confirm` on his own paste — but a REPLAY (a player's confirm completing the pasted add) still counted any earlier
 * confirmation of theirs in the event. The organiser pastes a pair: his own puppet (an account he doesn't follow, so it
 * is asked) and a stranger's phone; the puppet confirms; the entry appeared at once if and only if the stranger had
 * confirmed in this event before — the phone's owner "acted in this event", one step later (the re-auditor's probe
 * aud4ProbeF2Replay is the first test). It also entered the stranger in a pair they never confirmed, their new ask
 * left dangling.
 * Now, on a replay, such an account counts as confirmed only through its answer to THIS add's own ask (the accepted
 * invitation carrying this replay: the same organiser, the same players). A pair of two unknown accounts still
 * completes when both answer, in either order.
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


const flow = async (before: boolean) => {
  db = mkDb('doubles');
  if (before) confirmedBefore(PRIV, 1); // the stranger acted in this event before (any confirmation)
  const r = await run(bulkEntries, ORG, { text: `A, ${phone(SHOW)}, B, ${phone(PRIV)}`, apply: true }); // SHOW = the organiser's puppet (unknown to him)
  const pre = r.body.lines.map((l: any) => l.status).join(',');
  const one = await run(answerInvite, SHOW, {}, { inviteId: pendingAsk(SHOW).id, action: 'accept' }); // the puppet confirms
  return `paste:${pre} sent:${r.body.sent} puppet:${one.statusCode}:${JSON.stringify(one.body)} entries:${db.t('tournament_entries').length} strangerAskPending:${!!pendingAsk(PRIV)}`;
};
test('PROBE aud4 F-2b replay: a puppet partner’s confirm says nothing about whether the stranger confirmed in this event before', async () => {
  const a = await flow(true); const b = await flow(false);
  expect(a).toBe(b);
  expect(a).toMatch(/entries:0 strangerAskPending:true$/);
});

test('an answer to another add (the same organiser, another pair) doesn’t count for this one', async () => {
  db = mkDb('doubles');
  await run(bulkEntries, ORG, { text: `A, ${phone(FRIEND)}, B, ${phone(PRIV)}`, apply: true });
  expect((await run(answerInvite, PRIV, {}, { inviteId: pendingAsk(PRIV).id, action: 'accept' })).statusCode).toBe(200);
  for (const e of db.t('tournament_entries')) (e as any).status = 'withdrawn';
  await run(bulkEntries, ORG, { text: `C, ${phone(SHOW)}, D, ${phone(PRIV)}`, apply: true });
  await run(answerInvite, SHOW, {}, { inviteId: pendingAsk(SHOW).id, action: 'accept' });
  expect(db.t('tournament_entries').filter((e: any) => e.status !== 'withdrawn')).toHaveLength(0);
  expect(!!pendingAsk(PRIV)).toBe(true);
});

test.each([['the puppet first', SHOW, PRIV], ['the stranger first', PRIV, SHOW]])('a pasted pair of two unknown accounts is entered once both answer (%s)', async (_n, first, second) => {
  db = mkDb('doubles');
  await run(bulkEntries, ORG, { text: `A, ${phone(SHOW)}, B, ${phone(PRIV)}`, apply: true });
  expect((await run(answerInvite, first, {}, { inviteId: pendingAsk(first).id, action: 'accept' })).statusCode).toBe(200);
  expect(db.t('tournament_entries')).toHaveLength(0);
  expect((await run(answerInvite, second, {}, { inviteId: pendingAsk(second).id, action: 'accept' })).statusCode).toBe(200);
  expect(db.t('tournament_entries')).toHaveLength(1);
});
