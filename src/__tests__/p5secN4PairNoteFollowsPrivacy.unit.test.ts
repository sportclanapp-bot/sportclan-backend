/**
 * Audit N4 (13 Dec 2026, S-22 neighbour): a doubles partner request's note (up to 120 characters) went into the
 * invitee's notification — and stayed on the request they read — whatever their "Who can message you" said; SEC-W-9
 * closed the same channel for gifts and play invites. The request still goes; the note follows the setting (as a DM
 * would): withheld → not in the notice, not kept on the request, reply message_withheld + notice.
 */
import { fakeDb } from './helpers/fakeSupabase';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const THEM = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const mkDb = (privacy: string, follows: boolean) => fakeDb({
  users: [
    { id: ME, name: 'Asha', username: 'asha', gender: 'female', dob: '1990-01-01', show_dob: true, message_privacy: 'everyone' },
    { id: THEM, name: 'Bina', username: 'bina', gender: 'female', dob: '1991-01-01', show_dob: true, message_privacy: privacy },
  ],
  follow_relationships: follows ? [{ id: 'f1', follower_id: ME, following_id: THEM }] : [],
  tournaments: [{ id: EV, name: 'Pune Doubles', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009', settings: { v: 1 }, start_date: '2027-03-03', entry_kind: 'doubles', fixtures_generated: false, format: 'knockout' }],
  tournament_entries: [], tournament_pair_invites: [],
});
let db = mkDb('everyone', false);
const mockNotify = jest.fn();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: (...a: unknown[]) => mockNotify(...a), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { createPairInvite } from '../controllers/pairEntries.controller';

const NOTE = 'Free on Sundays — call me on 98xxxxxx';
const invite = async () => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await createPairInvite({ userId: ME, params: { id: EV }, query: {}, body: { invitee_id: THEM, note: NOTE }, headers: {} } as any, r);
  await new Promise((ok) => setImmediate(ok));
  return r;
};
const told = () => (mockNotify.mock.calls.at(-1)?.[1] as { userId: string; body: string } | undefined);
const stored = () => (db.t('tournament_pair_invites')[0] as { note: string | null } | undefined)?.note;
beforeEach(() => mockNotify.mockClear());

test('“Who can message you: No one” — the request goes, the note doesn’t (notice, stored request, reply says so)', async () => {
  db = mkDb('nobody', false);
  const r = await invite();
  expect(r.statusCode).toBe(200);
  expect(told()?.userId).toBe(THEM);
  expect(told()?.body).not.toContain(NOTE);
  expect(stored()).toBeNull();
  expect(r.body.message_withheld).toBe(true);
  expect(r.body.notice).toMatch(/without your message/);
});

test('“Followers” and the sender doesn’t follow them — withheld', async () => {
  db = mkDb('followers', false);
  const r = await invite();
  expect(told()?.body).not.toContain(NOTE);
  expect(stored()).toBeNull();
  expect(r.body.message_withheld).toBe(true);
});

test('“Followers” and the sender follows them — the note goes', async () => {
  db = mkDb('followers', true);
  const r = await invite();
  expect(told()?.body).toContain(NOTE);
  expect(stored()).toBe(NOTE);
  expect(r.body.message_withheld).toBeUndefined();
});

test('“Everyone” — the note goes, as before', async () => {
  db = mkDb('everyone', false);
  const r = await invite();
  expect(r.statusCode).toBe(200);
  expect(told()?.body).toContain(NOTE);
  expect(stored()).toBe(NOTE);
});
