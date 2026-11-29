/**
 * E64-009 · the organisers (creator AND co-organisers) hear about entries: a new
 * entry or waitlist join, a team withdrawing (and whether it had paid), and a
 * waitlisted team moving up to approval. Never the person whose action it was.
 * Same fake database as e080EntryNoticeReachesCoCaptains.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'dddddddd-dddd-4ddd-8ddd-000000000001';
const CO1 = 'dddddddd-dddd-4ddd-8ddd-000000000002';
const CO2 = 'dddddddd-dddd-4ddd-8ddd-000000000003';
const CAP = (n: number) => `dddddddd-dddd-4ddd-8ddd-1${String(n).padStart(11, '0')}`;
const TEAM = (n: number) => `dddddddd-dddd-4ddd-8ddd-2${String(n).padStart(11, '0')}`;
const SID = 'sport-cr';
const CUP = 'dddddddd-dddd-4ddd-8ddd-000000000100';
const NAMES = ['Ambegaon Aces', 'Baner Blasters', 'Tilak Road Tigers', 'Kothrud Kings'];

const mk = (t: Record<string, unknown> = {}) => fakeDb({
  users: [ORG, CO1, CO2, ...NAMES.map((_, i) => CAP(i))].map((id) => ({ id, name: id.slice(-3), username: id.slice(-3) })),
  tournaments: [{ id: CUP, name: 'Pune Cup', status: 'upcoming', sport_id: SID, max_teams: 2, entry_fee: 2000, created_by: ORG, settings: { v: 1 }, start_date: '2026-12-05', entry_kind: 'team', fixtures_generated: false, ...t }],
  tournament_organisers: [{ tournament_id: CUP, user_id: CO1 }, { tournament_id: CUP, user_id: CO2 }],
  teams: NAMES.map((name, i) => ({ id: TEAM(i), name, sport_id: SID, kind: 'club', deleted_at: null })),
  team_members: NAMES.map((_, i) => ({ team_id: TEAM(i), user_id: CAP(i), role: 'captain' })),
});
let db = mk();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const told: Array<{ actor: string; userId: string; type: string; title: string; body: string; data?: Record<string, string> }> = [];
jest.mock('../utils/notify', () => ({
  notifyUnlessBlocked: jest.fn(async (actor: string, n: { userId: string; type: string; title: string; body: string }) => { told.push({ actor, ...n }); }),
  notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []),
}));
jest.mock('../utils/blocks', () => ({ isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));

// eslint-disable-next-line import/first
import { createEntry, updateEntry, updateTournament } from '../controllers/tournaments.controller';

const run = async (fn: any, userId: string, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const enter = async (n: number) => (await run(createEntry, CAP(n), { id: CUP }, { team_id: TEAM(n) })).body.entry;
const of = (type: string) => told.filter((t) => t.type === type);
const to = (type: string) => of(type).map((t) => t.userId).sort();
beforeEach(() => { db = mk(); told.length = 0; });

describe('E64-009 · entry news reaches every organiser', () => {
  test('a new entry: the creator and both co-organisers hear', async () => {
    await enter(0);
    expect(to('entry_requested')).toEqual([ORG, CO1, CO2].sort());
    expect(of('entry_requested')[0]!.body).toBe('Ambegaon Aces requested to enter Pune Cup.');
  });

  test('a waitlist join: the same three hear it', async () => {
    await enter(0); await enter(1);
    told.length = 0;
    await enter(2);
    expect(to('entry_requested')).toEqual([ORG, CO1, CO2].sort());
    expect(of('entry_requested')[0]!.body).toBe('Tilak Road Tigers joined the waitlist for Pune Cup.');
  });

  test('a co-organiser who enters their own team isn’t told of it', async () => {
    db.t('team_members').push({ team_id: TEAM(3), user_id: CO1, role: 'vice_captain' });
    await run(createEntry, CO1, { id: CUP }, { team_id: TEAM(3) });
    expect(to('entry_requested')).toEqual([ORG, CO2].sort());
  });

  test('a paid team withdraws: every organiser hears it had paid; the captain isn’t told of their own act', async () => {
    const e = await enter(0);
    await run(updateEntry, ORG, { id: CUP, entryId: e.id }, { status: 'approved' });
    await run(updateEntry, CO1, { id: CUP, entryId: e.id }, { fee_paid: true, fee_note: 'UPI' });
    told.length = 0;
    const r = await run(updateEntry, CAP(0), { id: CUP, entryId: e.id }, { status: 'withdrawn' });
    expect(r.statusCode).toBe(200);
    expect(to('entry_withdrawn')).toEqual([ORG, CO1, CO2].sort());
    const n = of('entry_withdrawn')[0]!;
    expect(n.title).toBe('A team withdrew');
    expect(n.body).toBe('Ambegaon Aces withdrew from Pune Cup. It had paid ₹2,000 (UPI): refund or keep it on Entries.');
    expect(n.data).toMatchObject({ tournamentId: CUP, entryId: e.id });
  });

  test('unpaid: it says so; no entry fee: nothing about fees', async () => {
    const e = await enter(0);
    told.length = 0;
    await run(updateEntry, CAP(0), { id: CUP, entryId: e.id }, { status: 'withdrawn' });
    expect(of('entry_withdrawn')[0]!.body).toBe('Ambegaon Aces withdrew from Pune Cup. It hadn’t paid the entry fee.');
    db = mk({ entry_fee: null }); told.length = 0;
    const f = await enter(1);
    told.length = 0;
    await run(updateEntry, CAP(1), { id: CUP, entryId: f.id }, { status: 'withdrawn' });
    expect(of('entry_withdrawn')[0]!.body).toBe('Baner Blasters withdrew from Pune Cup.');
  });

  test('the organiser withdraws a team: the co-organisers hear, not the organiser', async () => {
    const e = await enter(0);
    told.length = 0;
    await run(updateEntry, ORG, { id: CUP, entryId: e.id }, { status: 'withdrawn' });
    expect(of('entry_withdrawn').filter((t) => t.title !== 'Withdrawn from a tournament').map((t) => t.userId).sort()).toEqual([CO1, CO2].sort());
  });

  test('(found while fixing) the organiser withdraws a team: its captain is told too', async () => {
    const e = await enter(0);
    told.length = 0;
    await run(updateEntry, ORG, { id: CUP, entryId: e.id }, { status: 'withdrawn' });
    const cap = of('entry_withdrawn').filter((t) => t.userId === CAP(0));
    expect(cap).toHaveLength(1);
    expect(cap[0]).toMatchObject({ title: 'Withdrawn from a tournament', body: 'Ambegaon Aces was withdrawn from Pune Cup. Ask the organiser if this is a mistake.', actor: ORG });
  });

  test('the captain withdraws his own team: he isn’t told of his own action', async () => {
    const e = await enter(0);
    told.length = 0;
    await run(updateEntry, CAP(0), { id: CUP, entryId: e.id }, { status: 'withdrawn' });
    expect(of('entry_withdrawn').some((t) => t.userId === CAP(0))).toBe(false);
  });

  test('withdrawing again tells nobody again', async () => {
    const e = await enter(0);
    await run(updateEntry, CAP(0), { id: CUP, entryId: e.id }, { status: 'withdrawn' });
    told.length = 0;
    await run(updateEntry, CAP(0), { id: CUP, entryId: e.id }, { status: 'withdrawn' });
    expect(of('entry_withdrawn')).toHaveLength(0);
  });

  test('a waitlisted team moves up to approval: every organiser is asked to approve it', async () => {
    const a = await enter(0); await enter(1); await enter(2);
    told.length = 0;
    await run(updateEntry, CAP(0), { id: CUP, entryId: a.id }, { status: 'withdrawn' });
    const up = of('entry_requested');
    expect(up.map((t) => t.userId).sort()).toEqual([ORG, CO1, CO2].sort());
    expect(up[0]!.body).toBe('Tilak Road Tigers moved off the waitlist — approve it on Entries.');
    expect(up[0]!.title).toBe('Waiting for approval · Pune Cup');
  });

  test('a bigger draw moves several up: one notice to the other organisers, not the one who changed it', async () => {
    await enter(0); await enter(1); await enter(2); await enter(3);
    told.length = 0;
    const r = await run(updateTournament, CO2, { id: CUP }, { max_teams: 8 });
    expect(r.statusCode).toBe(200);
    const up = of('entry_requested');
    expect(up.map((t) => t.userId).sort()).toEqual([ORG, CO1].sort());
    expect(up[0]!.body).toBe('Tilak Road Tigers and Kothrud Kings moved off the waitlist — approve them on Entries.');
  });
});

describe('E64-009 · teamsWords', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { teamsWords } = require('../utils/organiserNotices');
  test.each([
    [['A'], 'A'], [['A', 'B'], 'A and B'], [['A', 'B', 'C', 'D'], 'A and 3 more'], [[null], 'A team'], [[null, null], '2 teams'], [[], 'No teams'],
  ])('%j → %s', (names, words) => expect(teamsWords(names)).toBe(words));
});
