/**
 * 17 Dec 2026 (the CH-020 cross-sport sweep, after a2b8857b — "no quantity caps"): reads of ALL of a user's teams were made
 * once, unranged, and PostgREST answers at most 1000 rows — so a user in more teams lost the rest. Then every team id went
 * into ONE `.in()` (thousands of ids: past what a request URL holds). Each read below must page (1000 at a time) and send
 * its ids in chunks of IN_CHUNK:
 *   - the account data export (my teams → my tournament entries),
 *   - account deletion handing over the teams the user captains,
 *   - the ORGANISER review gate (playedInTournamentOrganisedBy: the reviewer's teams → entries → the organiser's tournaments),
 *   - the tournament_veteran badge (the user's teams → entered tournaments).
 * The fake database answers at most 1000 rows a request, as PostgREST does.
 */
import { fakeDb } from './helpers/fakeSupabase';

const mockIns: Array<{ table: string; col: string; n: number }> = [];
let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({
  get supabase() {
    return {
      rpc: mockDb.client.rpc,
      from: (table: string) => {
        const b = mockDb.client.from(table);
        const plain = b.in;
        b.in = (col: string, vs: unknown[]) => { mockIns.push({ table, col, n: vs.length }); return plain(col, vs); };
        return b;
      },
    };
  },
}));

// eslint-disable-next-line import/first
import { IN_CHUNK } from '../utils/selectAll';

const U = 'user-0001';
const team = (n: number) => `team-${String(n).padStart(5, '0')}`;
const memberRows = (userId: string, count: number, role = 'player') =>
  Array.from({ length: count }, (_, i) => ({ id: `tm-${userId}-${String(i).padStart(5, '0')}`, user_id: userId, team_id: team(i), role, joined_at: '2026-01-01' }));
const widestIn = (table: string) => Math.max(0, ...mockIns.filter((x) => x.table === table).map((x) => x.n));
beforeEach(() => { mockIns.length = 0; });

describe('the account data export', () => {
  const run = async () => {
    const { exportData } = require('../controllers/account.controller') as typeof import('../controllers/account.controller');
    let body = '';
    const res: any = { setHeader: jest.fn(), status: jest.fn(() => res), json: jest.fn(() => res), send: jest.fn((b: string) => { body = b; return res; }) };
    await exportData({ userId: U } as any, res);
    return JSON.parse(body) as Record<string, any>;
  };

  test('a user in 2,500 teams: the tournament entries of every team are in the file (ids sent in chunks)', async () => {
    mockDb = fakeDb({
      users: [{ id: U, name: 'Asha' }],
      team_members: memberRows(U, 2500),
      tournament_entries: [
        { id: 'e1', tournament_id: 'T-early', team_id: team(5), status: 'approved' },
        { id: 'e2', tournament_id: 'T-late', team_id: team(2400), status: 'approved' },
        { id: 'e3', tournament_id: 'T-other', team_id: 'team-not-hers', status: 'approved' },
      ],
    }, { maxRows: 1000 });
    const out = await run();
    expect(out.teams).toHaveLength(2500); // control: this section already paged
    expect((out.tournament_entries as Array<{ tournament_id: string }>).map((e) => e.tournament_id).sort()).toEqual(['T-early', 'T-late']);
    expect(widestIn('tournament_entries')).toBeLessThanOrEqual(IN_CHUNK);
    expect(out.incompleteSections).toEqual([]);
  });

  test('control: a user in no team has no tournament_entries section', async () => {
    mockDb = fakeDb({ users: [{ id: U }], team_members: [] }, { maxRows: 1000 });
    const out = await run();
    expect(out.tournament_entries).toBeUndefined();
  });
});

describe('account deletion hands over every team the user captains', () => {
  test('the 1,101st captained team’s vice-captain becomes captain (no team stranded past 1000)', async () => {
    const { resolveCaptainciesOnDelete } = require('../controllers/account.controller') as { resolveCaptainciesOnDelete?: (u: string) => Promise<void> };
    expect(typeof resolveCaptainciesOnDelete).toBe('function');
    mockDb = fakeDb({
      team_members: [
        ...memberRows(U, 1200, 'captain'),
        { id: 'tm-v-early', user_id: 'vice-early', team_id: team(3), role: 'vice_captain', joined_at: '2026-02-01' },
        { id: 'tm-v-late', user_id: 'vice-late', team_id: team(1100), role: 'vice_captain', joined_at: '2026-02-01' },
      ],
      teams: [],
    }, { maxRows: 1000 });
    await resolveCaptainciesOnDelete!(U);
    const role = (userId: string, t: string) => mockDb.tables.team_members!.find((r) => r.user_id === userId && r.team_id === t)?.role;
    expect(role('vice-early', team(3))).toBe('captain'); // control: inside the first 1000
    expect(role('vice-late', team(1100))).toBe('captain');
    expect(role(U, team(1100))).toBe('player');
    expect(widestIn('teams')).toBeLessThanOrEqual(IN_CHUNK); // the disbanded check, in chunks
  });

  test('a team of 1,200 members: its vice-captain who joined last still succeeds (not the oldest member)', async () => {
    const { resolveCaptainciesOnDelete } = require('../controllers/account.controller') as { resolveCaptainciesOnDelete: (u: string) => Promise<void> };
    const big = team(7);
    mockDb = fakeDb({
      team_members: [
        { id: 'tm-cap', user_id: U, team_id: big, role: 'captain', joined_at: '2025-01-01' },
        ...Array.from({ length: 1199 }, (_, i) => ({ id: `tm-p${i}`, user_id: `p${String(i).padStart(5, '0')}`, team_id: big, role: 'player', joined_at: `2026-01-01T00:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z` })),
        { id: 'tm-vice', user_id: 'vice-newest', team_id: big, role: 'vice_captain', joined_at: '2026-12-01' },
      ],
      teams: [],
    }, { maxRows: 1000 });
    await resolveCaptainciesOnDelete(U);
    const role = (userId: string) => mockDb.tables.team_members!.find((r) => r.user_id === userId && r.team_id === big)?.role;
    expect(role('vice-newest')).toBe('captain');
    expect(role('p00000')).toBe('player'); // the oldest member is not made captain
  });
});

describe('the organiser review gate: the reviewer played in a tournament this user ran', () => {
  const ORG = 'org-1'; const CO = 'org-co'; const NOBODY = 'org-none';
  const seed = () => {
    const entries = [
      // 1,500 approved entries of the reviewer's first teams, in other people's tournaments
      ...Array.from({ length: 1500 }, (_, i) => ({ id: `e${i}`, tournament_id: `Y${String(i).padStart(5, '0')}`, team_id: team(i), status: 'approved' })),
      { id: 'e-org', tournament_id: 'X-org', team_id: team(2300), status: 'approved' },
      { id: 'e-co', tournament_id: 'Z-co', team_id: team(2450), status: 'approved' },
      { id: 'e-pending', tournament_id: 'P-none', team_id: team(2460), status: 'pending' },
    ];
    mockDb = fakeDb({
      team_members: memberRows('reviewer', 2500),
      tournament_entries: entries,
      tournaments: [
        ...Array.from({ length: 1500 }, (_, i) => ({ id: `Y${String(i).padStart(5, '0')}`, created_by: 'someone-else' })),
        { id: 'X-org', created_by: ORG }, { id: 'Z-co', created_by: 'someone-else' }, { id: 'P-none', created_by: NOBODY },
      ],
      tournament_organisers: [{ tournament_id: 'Z-co', user_id: CO }],
    }, { maxRows: 1000 });
  };
  const gate = () => (require('../controllers/users.controller') as { playedInTournamentOrganisedBy?: (r: string, o: string) => Promise<boolean> }).playedInTournamentOrganisedBy;

  test('found through the reviewer’s 2,301st team (the creator) and 2,451st team (a co-organiser)', async () => {
    expect(typeof gate()).toBe('function');
    seed();
    expect(await gate()!('reviewer', ORG)).toBe(true);
    expect(await gate()!('reviewer', CO)).toBe(true);
    expect(widestIn('tournament_entries')).toBeLessThanOrEqual(IN_CHUNK);
    expect(widestIn('tournaments')).toBeLessThanOrEqual(IN_CHUNK);
    expect(widestIn('tournament_organisers')).toBeLessThanOrEqual(IN_CHUNK);
  });

  test('OWN-4 (board audit): pages in a stable order — the database may answer an unordered read in any order each page', async () => {
    seed();
    mockDb = fakeDb({ ...Object.fromEntries(Object.entries(mockDb.tables).map(([k, v]) => [k, v])) }, { maxRows: 1000, unordered: true });
    expect(await gate()!('reviewer', ORG)).toBe(true);
    expect(await gate()!('reviewer', CO)).toBe(true);
  });

  test('OWN-4 (board audit): one team in 2,500 tournaments — its entries come back in pages, in a stable order', async () => {
    const entries = Array.from({ length: 2500 }, (_, i) => ({ id: `f${i}`, tournament_id: `W${String(i).padStart(5, '0')}`, team_id: team(0), status: 'approved' }));
    entries[800] = { ...entries[800]!, tournament_id: 'X-org' }; // a row the three unordered pages of this fake never return (0–418 and 1257–2499 come back)
    mockDb = fakeDb({
      team_members: memberRows('reviewer', 3), tournament_entries: entries,
      tournaments: [...entries.map((e) => ({ id: e.tournament_id, created_by: 'someone-else' })).filter((x) => x.id !== 'X-org'), { id: 'X-org', created_by: ORG }],
      tournament_organisers: [],
    }, { maxRows: 1000, unordered: true });
    expect(await gate()!('reviewer', ORG)).toBe(true);
  });

  test('control: a pending entry or an organiser of none of them is not proof', async () => {
    seed();
    expect(await gate()!('reviewer', NOBODY)).toBe(false);
    expect(await gate()!('reviewer', 'org-unknown')).toBe(false);
  });
});

describe('the tournament_veteran badge counts every team’s tournaments', () => {
  const seed = (threshold: number) => {
    mockDb = fakeDb({
      badges: [{ id: 'b-vet', slug: 'tournament_veteran', category: 'general', threshold }],
      user_badges: [],
      team_members: memberRows(U, 2000),
      tournament_entries: Array.from({ length: 2000 }, (_, i) => ({ id: `e${i}`, tournament_id: `T${i}`, team_id: team(i), status: 'approved' })),
    }, { maxRows: 1000 });
  };
  const evaluate = () => (require('../controllers/badges.controller') as typeof import('../controllers/badges.controller')).evaluateBadgesForUser(U);

  test('2,000 tournaments through 2,000 teams reach a 1,100 threshold', async () => {
    seed(1100);
    const r = await evaluate();
    expect(r.badges.map((b) => b.slug)).toEqual(['tournament_veteran']);
    expect(widestIn('tournament_entries')).toBeLessThanOrEqual(IN_CHUNK);
  });

  test('control: they do not reach 2,001', async () => {
    seed(2001);
    expect((await evaluate()).awarded).toBe(0);
  });
});

describe('the caller’s own entries in a big Swiss / ladder: the entry ids go in chunks', () => {
  const seed = () => {
    mockDb = fakeDb({
      team_members: [
        { id: 'tm-a', user_id: U, team_id: team(350), role: 'captain' },
        { id: 'tm-b', user_id: U, team_id: team(20), role: 'player' },
      ],
    }, { maxRows: 1000 });
  };
  const ids = Array.from({ length: 400 }, (_, i) => team(i));

  test('Swiss bye requests: a 400-entry Swiss finds the caller’s entry (no 400-id request)', async () => {
    const { myEntries } = require('../controllers/swiss.controller') as { myEntries?: (c: unknown, u: string) => Promise<string[]> };
    expect(typeof myEntries).toBe('function');
    seed();
    expect(await myEntries!({ ids, t: { entry_kind: 'team' } }, U)).toEqual([team(350)]); // a team: its captain only
    expect(widestIn('team_members')).toBeLessThanOrEqual(IN_CHUNK);
  });

  test('ladder: a 400-rung ladder finds the caller’s teams (all, and managed only)', async () => {
    const { myEntryTeams } = require('../controllers/tournaments.controller') as { myEntryTeams?: (u: string, t: string[], m?: boolean) => Promise<string[]> };
    expect(typeof myEntryTeams).toBe('function');
    seed();
    expect((await myEntryTeams!(U, ids)).sort()).toEqual([team(20), team(350)]);
    expect(await myEntryTeams!(U, ids, true)).toEqual([team(350)]);
    expect(widestIn('team_members')).toBeLessThanOrEqual(IN_CHUNK);
  });
});
