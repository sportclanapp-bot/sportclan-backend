/**
 * E64-004 (E2E cricket 64, 29 Nov 2026) · a captain who declined Akshay's request by mistake couldn't
 * undo it, and Akshay was told to wait 24 hours, so Hadapsar played 7 of 8. Now: the captain can approve
 * a declined request (the undo), sees the requests declined in the last day (?include=declined), and
 * adding the player directly settles his old request; the declined player is told to ask the captain.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatsForTeam: jest.fn(async () => undefined), syncAfterSuccess: jest.fn() }));
jest.mock('../utils/blocks', () => ({ blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/activeUser', () => ({ excludeDeletedEmbed: (q: unknown) => q }));

// eslint-disable-next-line import/first
import { addTeamMember, decideJoinRequest, listJoinRequests } from '../controllers/teams.controller';

const TEAM = '11111111-1111-4111-8111-111111111111';
const CAP = '22222222-2222-4222-8222-222222222222';
const AKSHAY = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const ago = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
const res = () => {
  const r: any = { statusCode: 200, body: null, on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const req = (params: object, body: object = {}, query: object = {}) => ({ userId: CAP, params: { id: TEAM, ...params }, body, query, headers: {} }) as never;

beforeEach(() => {
  db = fakeDb({
    teams: [{ id: TEAM, name: 'Hadapsar Hawks', join_policy: 'approval' }],
    team_members: [{ id: 'mc', team_id: TEAM, user_id: CAP, role: 'captain' }],
    users: [{ id: CAP, name: 'Ajinkya More' }, { id: AKSHAY, name: 'Akshay Chavan' }, { id: OTHER, name: 'Old Decline' }],
    team_join_requests: [
      { id: 'r1', team_id: TEAM, user_id: AKSHAY, status: 'rejected', requested_at: ago(2), decided_at: ago(1), decided_by: CAP },
      { id: 'r2', team_id: TEAM, user_id: OTHER, status: 'rejected', requested_at: ago(50), decided_at: ago(48), decided_by: CAP },
    ],
    team_bans: [],
    notifications: [],
  });
});

describe('E64-004 undo a mistaken decline', () => {
  test('the captain approves a declined request: he is a member, the request approved', async () => {
    const r = res();
    await decideJoinRequest(req({ userId: AKSHAY }, { status: 'approved' }), r);
    expect(r.statusCode).toBe(200);
    expect(db.tables.team_members.some((m: any) => m.user_id === AKSHAY && m.role === 'player')).toBe(true);
    expect(db.tables.team_join_requests.find((x: any) => x.id === 'r1')!.status).toBe('approved');
  });
  test('declining again a declined request is still refused (only the undo is new)', async () => {
    const r = res();
    await decideJoinRequest(req({ userId: AKSHAY }, { status: 'rejected' }), r);
    expect(r.statusCode).toBe(404);
  });
  test('the list shows the requests declined in the last day, only when asked', async () => {
    const withIt = res();
    await listJoinRequests(req({}, {}, { include: 'declined' }), withIt);
    expect(withIt.body.requests).toEqual([]);
    expect(withIt.body.declined.map((x: any) => x.user_id)).toEqual([AKSHAY]); // the 2-day-old one is past the cooldown
    const old = res();
    await listJoinRequests(req({}, {}, {}), old);
    expect(old.body.declined).toBeUndefined(); // an older app: pending only, as before
  });
  test('adding him by search settles his declined request', async () => {
    const r = res();
    await addTeamMember(req({}, { user_id: AKSHAY }), r);
    expect(r.statusCode).toBe(200);
    expect(db.tables.team_join_requests.find((x: any) => x.id === 'r1')!.status).toBe('approved');
  });
});

describe('E64-004 the declined player is told what to do', () => {
  test('the cooldown reply says to ask the captain', () => {
    const fs = jest.requireActual('fs') as typeof import('fs');
    const src = fs.readFileSync(require('path').join(__dirname, '..', 'controllers', 'teams.controller.ts'), 'utf8');
    expect(src).toContain('You can request again in about ${hrs}h, or ask the captain to add you.');
  });
});
