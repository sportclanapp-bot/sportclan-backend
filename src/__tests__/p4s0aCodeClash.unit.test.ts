/**
 * Phase 4 scale fix 0a (12 Dec 2026): the 777-entrant chess run lost an entry — the hidden entry team's
 * join code clashed with another team's on `teams_join_code_key`, the insert had no retry, the player got
 * a 500 and no entry. Every insert of a code a unique key guards (an entry team's and a team's join code,
 * a tournament's and its events' entry codes, a new account's referral code) now tries a fresh code on a
 * clash of THAT key; out of tries it answers CODE_BUSY (503), never a lost row in silence. A clash on any
 * other key is not retried. The clash is forced here (a clash is luck in a real run).
 */
import fs from 'fs';
import path from 'path';
import { fakeDb } from './helpers/fakeSupabase';
import { CODE_TRIES, isCodeClash, randomCode, CODE_CHARS } from '../utils/uniqueCode';

let db = fakeDb();
/** Per table: which insert calls (in order) are refused as a clash of `col` (or of `key`, another unique key). */
let clash: Record<string, { col: string; plan: boolean[]; key?: string; calls: number; tried: string[] }> = {};
jest.mock('../utils/supabase', () => ({
  get supabase() {
    return {
      ...db.client,
      from: (t: string) => {
        const b = db.client.from(t);
        const c = clash[t];
        if (!c) return b;
        const real = b.insert;
        b.insert = (rows: any) => {
          const list = Array.isArray(rows) ? rows : [rows];
          c.tried.push(...list.map((r: any) => r[c.col]));
          if (c.plan[c.calls++]) {
            const error = { code: '23505', message: `duplicate key value violates unique constraint "${c.key ?? `${t}_${c.col}_key`}"`, details: c.key ? 'Key (id)=(x) already exists.' : `Key (${c.col})=(${list[0][c.col]}) already exists.` };
            const chain: any = { select: () => chain, single: () => chain, maybeSingle: () => chain, then: (ok: any) => Promise.resolve(ok({ data: null, error })) };
            return chain;
          }
          return real(rows);
        };
        return b;
      },
    };
  },
}));
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(async () => undefined), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []),
}));
jest.mock('../utils/blocks', () => ({ isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), canManageTournament: jest.fn(async () => true), logAdminAction: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket' })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => null), activeSportIds: jest.fn(async () => null) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
const mockOtp = new Map<string, { code: string; purpose: string }>();
jest.mock('../utils/otpStore', () => ({
  setOtp: jest.fn(async () => undefined), getOtp: jest.fn(async (p: string) => mockOtp.get(p) ?? null), deleteOtp: jest.fn(async () => undefined),
  bumpCounter: jest.fn(async () => 1), readCounter: jest.fn(async () => 0), clearCounter: jest.fn(async () => undefined),
}));
jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(async () => { throw new Error('no network in tests'); }) } }));
jest.mock('bcryptjs', () => ({ hash: jest.fn(async () => 'hash'), compare: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { enterSelf } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { createTeam } from '../controllers/teams.controller';
// eslint-disable-next-line import/first
import { createTournament } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { register } from '../controllers/auth.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';

const ORG = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const P = 'cccccccc-cccc-4ccc-8ccc-000000000002';
const EV = 'cccccccc-cccc-4ccc-8ccc-000000000099';
const SPORT = 'cccccccc-cccc-4ccc-8ccc-000000000077';
const call = async (fn: any, userId: string | undefined, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {}, header: () => undefined, ip: '127.0.0.1', socket: {} } as any, r);
  return r;
};
const seed = () => fakeDb({
  users: [ORG, P].map((id, i) => ({ id, name: `P${i}`, username: `p${i}`, gender: 'male', dob: '1990-01-01' })),
  tournaments: [{ id: EV, name: 'Chess Open', status: 'upcoming', sport_id: SPORT, max_teams: 1024, created_by: ORG, settings: { v: 1, entry: 'open' }, start_date: '2026-12-20', entry_kind: 'singles', fixtures_generated: false }],
  teams: [], team_members: [], cities: [], tournament_invites: [], tournament_entries: [],
});
beforeEach(() => { db = seed(); clash = {}; mockOtp.clear(); });
const plan = (table: string, col: string, p: boolean[], key?: string) => { clash[table] = { col, plan: p, key, calls: 0, tried: [] }; };

describe('a singles entry (the lost chess entry)', () => {
  test('its entry team’s join code clashes once: a fresh code, and the entry is made', async () => {
    plan('teams', 'join_code', [true]);
    const r = await call(enterSelf, P, { id: EV });
    expect(r.statusCode).toBe(200);
    expect(db.t('tournament_entries')).toHaveLength(1);
    const team = db.t('teams')[0] as any;
    expect(clash.teams!.tried).toHaveLength(2);
    expect(clash.teams!.tried[0]).not.toBe(clash.teams!.tried[1]);
    expect(team.join_code).toBe(clash.teams!.tried[1]);
    expect(team.join_code).toMatch(/^E[A-HJ-NP-Z2-9]{6}$/);
  });
  test('every try clashes: a clean 503 CODE_BUSY after a bounded number of tries, nothing half-made', async () => {
    plan('teams', 'join_code', Array(50).fill(true));
    const r = await call(enterSelf, P, { id: EV });
    expect([r.statusCode, r.body.code]).toEqual([503, 'CODE_BUSY']);
    expect(clash.teams!.tried).toHaveLength(CODE_TRIES);
    expect(db.t('tournament_entries')).toHaveLength(0);
    expect(db.t('teams')).toHaveLength(0);
  });
  test('a clash on another unique key is not retried', async () => {
    plan('teams', 'join_code', [true], 'teams_pkey');
    const r = await call(enterSelf, P, { id: EV });
    expect(r.statusCode).toBe(500);
    expect(clash.teams!.tried).toHaveLength(1);
  });
});

test('a team’s join code clashes once: the team is made with a fresh code', async () => {
  plan('teams', 'join_code', [true]);
  const r = await call(createTeam, ORG, {}, { sport_id: SPORT, name: 'Lions' });
  expect(r.statusCode).toBe(200);
  expect(clash.teams!.tried).toHaveLength(2);
  expect(r.body.team.join_code).toBe(clash.teams!.tried[1]);
  plan('teams', 'join_code', Array(50).fill(true));
  const busy = await call(createTeam, ORG, {}, { sport_id: SPORT, name: 'Tigers' });
  expect([busy.statusCode, busy.body.code]).toEqual([503, 'CODE_BUSY']);
});

test('a tournament’s entry code clashes once: it is made with a fresh code', async () => {
  plan('tournaments', 'entry_code', [true]);
  const r = await call(createTournament, ORG, {}, { sport_id: SPORT, name: 'Pune Cup', format: 'knockout', max_teams: 64 });
  expect(r.statusCode).toBe(200);
  expect(clash.tournaments!.tried).toHaveLength(2);
  expect(r.body.tournament.entry_code).toBe(clash.tournaments!.tried[1]);
  plan('tournaments', 'entry_code', Array(50).fill(true));
  const busy = await call(createTournament, ORG, {}, { sport_id: SPORT, name: 'Pune Cup 2', format: 'knockout', max_teams: 64 });
  expect([busy.statusCode, busy.body.code]).toEqual([503, 'CODE_BUSY']);
});

test('its events’ entry codes clash once (one insert for all events): every event is made, fresh codes', async () => {
  plan('tournaments', 'entry_code', [false, true]); // the parent goes in; the events' first insert clashes
  const r = await call(createTournament, ORG, {}, { sport_id: SPORT, name: 'Badminton Open', events: [{ label: 'MS', format: 'knockout', max_teams: 8 }, { label: 'WS', format: 'knockout', max_teams: 8 }] });
  expect(r.statusCode).toBe(200);
  expect(r.body.tournament.events).toHaveLength(2);
  const codes = r.body.tournament.events.map((e: any) => e.entry_code);
  expect(codes).toEqual(clash.tournaments!.tried.slice(3, 5)); // parent, 2 clashed, then these 2
  expect(codes.some((c: string) => clash.tournaments!.tried.slice(1, 3).includes(c))).toBe(false); // fresh codes, not the clashed ones again
  expect(new Set([...codes, r.body.tournament.entry_code]).size).toBe(3);
});

// integration/next (p4 0a + the board's all-or-nothing events, merged): every try of the events' insert clashes — a clean
// 503 CODE_BUSY with the parent taken back (never a parent left with no events, never a bare 500)
test('its events’ entry codes clash on every try: 503 CODE_BUSY, the parent taken back', async () => {
  plan('tournaments', 'entry_code', [false, ...Array(50).fill(true)]);
  const before = db.t('tournaments').length;
  const r = await call(createTournament, ORG, {}, { sport_id: SPORT, name: 'Busy Open', events: [{ label: 'MS', format: 'knockout', max_teams: 8 }, { label: 'WS', format: 'knockout', max_teams: 8 }] });
  expect([r.statusCode, r.body.code]).toEqual([503, 'CODE_BUSY']);
  expect(db.t('tournaments')).toHaveLength(before);
});

test('a new account’s referral code clashes once: the account is made with a fresh one', async () => {
  plan('users', 'referral_code', [true]);
  mockOtp.set('+919876543210', { code: '482913', purpose: 'register' });
  const r = await call(register, undefined, {}, { phone: '9876543210', code: '482913', name: 'Arjun', username: 'arjun_new', dob: '1995-04-10' /* integration/next: p5-early W-3 asks a date of birth at sign-up */ });
  expect(r.statusCode).toBe(200);
  expect(clash.users!.tried).toHaveLength(2);
  expect(r.body.user.referral_code).toBe(clash.users!.tried[1]);
  expect(r.body.user.referral_code).toMatch(/^SC[A-HJ-NP-Z2-9]{6}$/);
});

test('bulk add makes its teams through the same retry', () => {
  const src = fs.readFileSync(path.join(__dirname, '../controllers/bulkAdd.controller.ts'), 'utf8');
  expect(src).toMatch(/insertWithFreshCode(<[^>]*>)?\('join_code'/);
});

test('the clash test and the code', () => {
  expect(isCodeClash({ code: '23505', message: 'duplicate key value violates unique constraint "teams_join_code_key"' }, 'join_code')).toBe(true);
  expect(isCodeClash({ code: '23505', details: 'Key (entry_code)=(ABC) already exists.' }, 'entry_code')).toBe(true);
  expect(isCodeClash({ code: '23505', message: 'duplicate key value violates unique constraint "users_phone_key"' }, 'referral_code')).toBe(false);
  expect(isCodeClash({ code: '23514', message: 'teams_join_code_key' }, 'join_code')).toBe(false);
  expect(isCodeClash(null, 'join_code')).toBe(false);
  const c = randomCode(6, 'E');
  expect(c).toHaveLength(7);
  expect([...c.slice(1)].every((ch) => CODE_CHARS.includes(ch))).toBe(true);
});

// Audit N2 (13 Dec 2026): SEC-W-8's bulk-teams invitation, accepted by a captain with no team of that name yet, made
// the team with the old look-up-then-insert join code — a clash lost the entry again. It goes through the retry too.
describe('a bulk-teams invitation accepted (the team is made in the captain’s name)', () => {
  const TEV = 'cccccccc-cccc-4ccc-8ccc-000000000098';
  const INV = 'cccccccc-cccc-4ccc-8ccc-000000000055';
  const withInvite = () => {
    db.t('tournaments').push({ id: TEV, name: 'Pune Cup', status: 'upcoming', sport_id: SPORT, max_teams: 16, created_by: ORG, settings: { v: 1 }, start_date: '2026-12-20', entry_kind: null, fixtures_generated: false, format: 'knockout' });
    db.t('tournament_invites').push({ id: INV, kind: 'entry', tournament_id: TEV, user_id: P, team_id: null, team_name: 'Lions', short_name: null, role: null, jersey_number: null, position: null, options: null, invited_by: ORG, status: 'pending', created_at: '2026-12-13T00:00:00Z', decided_at: null });
  };
  test('its join code clashes once: a fresh code, the team is made and entered', async () => {
    withInvite();
    plan('teams', 'join_code', [true]);
    const r = await call(answerInvite, P, { inviteId: INV, action: 'accept' });
    expect(r.statusCode).toBe(200);
    expect(clash.teams!.tried).toHaveLength(2);
    expect(clash.teams!.tried[0]).not.toBe(clash.teams!.tried[1]);
    const team = db.t('teams').find((x: any) => x.name === 'Lions') as any;
    expect(team.join_code).toBe(clash.teams!.tried[1]);
    expect(db.t('tournament_entries').filter((e: any) => e.tournament_id === TEV)).toHaveLength(1);
  });
  test('every try clashes: 503 CODE_BUSY, no team, the invitation still waiting', async () => {
    withInvite();
    plan('teams', 'join_code', Array(50).fill(true));
    const r = await call(answerInvite, P, { inviteId: INV, action: 'accept' });
    expect([r.statusCode, r.body.code]).toEqual([503, 'CODE_BUSY']);
    expect(clash.teams!.tried).toHaveLength(CODE_TRIES);
    expect(db.t('teams')).toHaveLength(0);
    expect((db.t('tournament_invites')[0] as any).status).toBe('pending');
  });
});
