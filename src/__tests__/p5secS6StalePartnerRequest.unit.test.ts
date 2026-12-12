/**
 * Phase 5 security S-6 · a stale partner-change request. Ravi + Priya are a pair; Ravi asks Sara to replace Priya
 * (pending); Priya asks Arun to replace Ravi and Arun accepts (Priya + Arun). Sara then accepted Ravi's old request:
 * nothing checked Ravi was still in the pair, so Priya and Arun were removed without a word and Sara was left alone
 * in the entry. Same fake database as E-088.
 */
import { fakeDb, fakeId } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const RAVI = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const AMIT = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
const PRIYA = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004';
const SARA = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009';
const AMIT2 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000012';
const NEHA = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005';
const SID = 'sport-bd';
const MS = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006';
const XD = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000007';
const CUP = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const mkDb = () => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01' },
    { id: RAVI, name: 'Ravi K', username: 'ravi', gender: 'male', dob: '1995-05-01' },
    { id: AMIT, name: 'Amit S', username: 'amit', gender: 'male', dob: '1996-05-01' },
    { id: PRIYA, name: 'Priya', username: 'priya', gender: 'female', dob: '1997-05-01' },
    { id: NEHA, name: 'Neha', username: 'neha', gender: 'female', dob: '2015-05-01' },
  ],
  tournaments: [
    { id: MS, name: 'Open · MS', status: 'upcoming', sport_id: SID, max_teams: 2, created_by: ORG, settings: { v: 1, category: { gender: 'men' } }, start_date: '2026-11-07', parent_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010', entry_kind: 'singles', fixtures_generated: false },
    { id: XD, name: 'Open · XD', status: 'upcoming', sport_id: SID, max_teams: 8, created_by: ORG, settings: { v: 1, category: { gender: 'mixed' }, entry: 'open' }, start_date: '2026-11-07', parent_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010', entry_kind: 'doubles', fixtures_generated: false },
    { id: CUP, name: 'Club Cup', status: 'upcoming', sport_id: SID, max_teams: 8, created_by: ORG, settings: null, start_date: '2026-11-07', entry_kind: 'team', fixtures_generated: false },
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010', name: 'Open', status: 'upcoming', sport_id: SID, created_by: ORG, is_parent: true },
  ],
});
let db = mkDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const notified: Array<{ userId: string; type: string; body: string }> = [];
jest.mock('../utils/notify', () => ({
  notifyUnlessBlocked: jest.fn(async (_a: string, n: { userId: string; type: string; body: string }) => { notified.push(n); }),
  notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []),
}));
let mockBlocked = new Set<string>();
jest.mock('../utils/blocks', () => ({
  isBlockedBetween: jest.fn(async (a: string, b: string) => mockBlocked.has(`${a}|${b}`) || mockBlocked.has(`${b}|${a}`)),
  blockedUserIds: jest.fn(async () => new Set()),
}));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));

// eslint-disable-next-line import/first
import { createPairInvite, answerPairInvite } from '../controllers/pairEntries.controller';

const run = async (fn: any, userId: string, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const entriesOf = (tid: string) => db.t('tournament_entries').filter((e) => e.tournament_id === tid);
const rosterOf = (teamId: string) => db.t('team_members').filter((m) => m.team_id === teamId).map((m) => `${m.user_id}:${m.role}`).sort();
beforeEach(() => { db = mkDb(); notified.length = 0; mockBlocked = new Set(); });

const pair = async () => {
  const inv = (await run(createPairInvite, RAVI, { id: XD }, { invitee_id: PRIYA })).body.invite;
  await run(answerPairInvite, PRIYA, { id: XD, inviteId: inv.id, action: 'accept' });
  return entriesOf(XD)[0];
};


const swap = async () => {
  db.t('users').push({ id: SARA, name: 'Sara', username: 'sara', gender: 'female', dob: '1990-01-01' });
  db.t('users').push({ id: AMIT2, name: 'Arun', username: 'arun', gender: 'male', dob: '1990-01-01' });
  const e = await pair(); // Ravi captain, Priya co-captain
  const stale = (await run(createPairInvite, RAVI, { id: XD }, { invitee_id: SARA, entry_id: e.id })).body.invite;
  const ch = (await run(createPairInvite, PRIYA, { id: XD }, { invitee_id: AMIT2, entry_id: e.id })).body.invite;
  expect((await run(answerPairInvite, AMIT2, { id: XD, inviteId: ch.id, action: 'accept' })).statusCode).toBe(200);
  expect(rosterOf(e.team_id)).toEqual([`${PRIYA}:captain`, `${AMIT2}:vice_captain`].sort());
  return { e, stale };
};

describe('S-6 · a request from a partner who has been changed out', () => {
  test('accepting the stale request is refused and the pair stays as it is', async () => {
    const { e, stale } = await swap();
    const r = await run(answerPairInvite, SARA, { id: XD, inviteId: stale.id, action: 'accept' });
    expect(r.statusCode).toBe(409);
    expect(rosterOf(e.team_id)).toEqual([`${PRIYA}:captain`, `${AMIT2}:vice_captain`].sort());
  });
  test('a change that is accepted closes the entry\'s other open change requests', async () => {
    const { stale } = await swap();
    expect(db.t('tournament_pair_invites').find((i) => i.id === stale.id)?.status).toBe('cancelled');
  });
  test('even a request still marked open is refused once its sender has left the pair', async () => {
    const { e, stale } = await swap();
    const row = db.t('tournament_pair_invites').find((i) => i.id === stale.id)!;
    row.status = 'pending'; // as if it had been missed
    const r = await run(answerPairInvite, SARA, { id: XD, inviteId: stale.id, action: 'accept' });
    expect(r.statusCode).toBe(409);
    expect(r.body.code).toBe('INVITE_CLOSED');
    expect(rosterOf(e.team_id)).toEqual([`${PRIYA}:captain`, `${AMIT2}:vice_captain`].sort());
    expect(row.status).toBe('cancelled');
  });
});
