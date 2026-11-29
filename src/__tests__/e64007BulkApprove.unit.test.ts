/**
 * E64-007 · "Approve all" for pending entries. POST /tournaments/:id/entries/approve
 * { entry_ids } runs the single ✓'s routine for each entry, in order, and answers
 * per entry: approved, waitlisted (the draw is full and the waitlist is on), or
 * failed with the reason. Organisers and co-organisers only; no top on how many.
 * Same fake database as e080EntryNoticeReachesCoCaptains.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const CO = 'cccccccc-cccc-4ccc-8ccc-000000000002';
const CAP = (n: number) => `cccccccc-cccc-4ccc-8ccc-1${String(n).padStart(11, '0')}`;
const TEAM = (n: number) => `cccccccc-cccc-4ccc-8ccc-2${String(n).padStart(11, '0')}`;
const ENTRY = (n: number) => `cccccccc-cccc-4ccc-8ccc-3${String(n).padStart(11, '0')}`;
const STRANGER = 'cccccccc-cccc-4ccc-8ccc-000000000009';
const SID = 'sport-cr';
const CUP = 'cccccccc-cccc-4ccc-8ccc-000000000100';

const mk = (n: number, t: Record<string, unknown> = {}) => fakeDb({
  users: [ORG, CO, STRANGER].map((id) => ({ id, name: id.slice(-2), username: id.slice(-2) })),
  tournaments: [{ id: CUP, name: 'Pune Cup', status: 'upcoming', sport_id: SID, max_teams: null, created_by: ORG, settings: { v: 1 }, start_date: '2026-12-05', entry_kind: 'team', fixtures_generated: false, ...t }],
  tournament_organisers: [{ tournament_id: CUP, user_id: CO }],
  teams: Array.from({ length: n }, (_, i) => ({ id: TEAM(i), name: `Team ${i}`, sport_id: SID, kind: 'club', deleted_at: null })),
  team_members: Array.from({ length: n }, (_, i) => ({ team_id: TEAM(i), user_id: CAP(i), role: 'captain' })),
  tournament_entries: Array.from({ length: n }, (_, i) => ({ id: ENTRY(i), tournament_id: CUP, team_id: TEAM(i), status: 'pending', entered_at: `2026-11-01T00:${String(i % 60).padStart(2, '0')}:00Z` })),
});
let db = mk(3);
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const notified: Array<{ userId: string; type: string }> = [];
const fanned: Array<{ ids: string[]; type: string; body: string }> = [];
jest.mock('../utils/notify', () => ({
  notifyUnlessBlocked: jest.fn(async (_a: string, n: { userId: string; type: string }) => { notified.push(n); }),
  notifyUser: jest.fn(), matchAudienceIds: jest.fn(async () => []),
  notifyUsers: jest.fn(async (ids: string[], n: { type: string; body: string }) => { fanned.push({ ids, type: n.type, body: n.body }); }),
}));
jest.mock('../utils/blocks', () => ({ isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
const synced: string[] = [];
jest.mock('../utils/tournamentChat', () => ({
  syncTournamentChatMembers: jest.fn(), canOpenTournamentChat: jest.fn(async () => false),
  syncAfterSuccess: jest.fn((_res: unknown, fn: () => void) => { synced.push('sync'); void fn; }),
}));

// eslint-disable-next-line import/first
import * as ctrl from '../controllers/tournaments.controller';

const approveEntries = (ctrl as unknown as Record<string, any>).approveEntries;
const run = async (userId: string, body: object) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await approveEntries({ userId, params: { id: CUP }, query: {}, body, headers: {} } as any, r);
  return r;
};
const statusOf = (n: number) => db.t('tournament_entries').find((e) => e.id === ENTRY(n))!.status;
beforeEach(() => { db = mk(3); notified.length = 0; fanned.length = 0; synced.length = 0; });

describe('E64-007 · approve many at once', () => {
  test('the endpoint exists', () => {
    expect(typeof approveEntries).toBe('function');
  });

  test('approves every pending entry sent, each told as by the single ✓, chat synced once', async () => {
    const r = await run(ORG, { entry_ids: [ENTRY(0), ENTRY(1), ENTRY(2)] });
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatchObject({ approved: 3, waitlisted: 0, failed: 0 });
    expect([0, 1, 2].map(statusOf)).toEqual(['approved', 'approved', 'approved']);
    expect(notified.filter((n) => n.type === 'entry_approved').map((n) => n.userId).sort()).toEqual([CAP(0), CAP(1), CAP(2)].sort());
    expect(synced).toHaveLength(1);
  });

  test('a co-organiser may do it too', async () => {
    const r = await run(CO, { entry_ids: [ENTRY(0)] });
    expect(r.statusCode).toBe(200);
    expect(statusOf(0)).toBe('approved');
  });

  test('past max teams with the waitlist on: the rest go to the waitlist, in order, and are told', async () => {
    db = mk(3, { max_teams: 2 });
    const r = await run(ORG, { entry_ids: [ENTRY(0), ENTRY(1), ENTRY(2)] });
    expect(r.body).toMatchObject({ approved: 2, waitlisted: 1, failed: 0 });
    expect([0, 1, 2].map(statusOf)).toEqual(['approved', 'approved', 'waitlisted']);
    expect(r.body.results[2]).toMatchObject({ entry_id: ENTRY(2), result: 'waitlisted' });
    expect(fanned.find((f) => f.type === 'entry_waitlisted')).toMatchObject({ ids: [CAP(2)] });
  });

  test('past max teams with the waitlist off: the rest stay pending, with the reason', async () => {
    db = mk(3, { max_teams: 2, settings: { v: 1, waitlist: false } });
    const r = await run(ORG, { entry_ids: [ENTRY(0), ENTRY(1), ENTRY(2)] });
    expect(r.body).toMatchObject({ approved: 2, waitlisted: 0, failed: 1 });
    expect(statusOf(2)).toBe('pending');
    expect(r.body.results[2]).toMatchObject({ result: 'failed', code: 'TOURNAMENT_FULL', error: 'Tournament is full' });
  });

  test('not pending any more, or not this tournament’s: said per entry, nothing else changes', async () => {
    db.t('tournament_entries').find((e) => e.id === ENTRY(1))!.status = 'withdrawn';
    db.t('tournament_entries').find((e) => e.id === ENTRY(2))!.status = 'approved';
    const unknown = 'cccccccc-cccc-4ccc-8ccc-399999999999';
    const r = await run(ORG, { entry_ids: [ENTRY(0), ENTRY(1), ENTRY(2), unknown] });
    expect(r.body.results.map((x: { result: string }) => x.result)).toEqual(['approved', 'failed', 'approved', 'failed']);
    expect(r.body.results[1]).toMatchObject({ code: 'NOT_PENDING', error: 'It withdrew.' });
    expect(r.body.results[3]).toMatchObject({ code: 'ENTRY_NOT_FOUND' });
    expect(statusOf(1)).toBe('withdrawn');
    // The already-approved one isn't approved (or announced) again.
    expect(notified.filter((n) => n.type === 'entry_approved').map((n) => n.userId)).toEqual([CAP(0)]);
  });

  test('not an organiser: 403, nothing approved', async () => {
    const r = await run(STRANGER, { entry_ids: [ENTRY(0)] });
    expect(r.statusCode).toBe(403);
    expect(statusOf(0)).toBe('pending');
  });

  test.each([[{}], [{ entry_ids: [] }], [{ entry_ids: ['nope'] }], [{ entry_ids: 'x' }]])('a bad body is a 400 (%j)', async (body) => {
    const r = await run(ORG, body);
    expect(r.statusCode).toBe(400);
    expect(r.body.code).toBe('BAD_ENTRY_IDS');
  });

  test('no top on how many: 320 entries in one go', async () => {
    db = mk(320);
    const ids = Array.from({ length: 320 }, (_, i) => ENTRY(i));
    const r = await run(ORG, { entry_ids: ids });
    expect(r.body.approved).toBe(320);
    expect(db.t('tournament_entries').every((e) => e.status === 'approved')).toBe(true);
  });
});
