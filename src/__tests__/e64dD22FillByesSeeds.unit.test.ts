/**
 * E64 decisions D-22 (G2-001, Dipak 30 Nov 2026): "best next-placed: fill the byes" fills the knockout's byes
 * when seeds go straight through. 4 groups of 3, 1 through per group, 2 seeds straight into the knockout →
 * a knockout of 8 (4 winners + 2 seeds = 6): the 2 open places go to the two best second-placed teams, not byes.
 * (Tournament row 12 of the pair tests left them as byes: openKnockoutPlaces ignored the seeds.)
 * In-memory Supabase, as build4_5BestThirds.
 */
type Row = Record<string, any>;
const db: Record<string, Row[]> = { tournaments: [], matches: [], tournament_entries: [], sports: [] };
jest.mock('../utils/supabase', () => {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let patch: Row | null = null;
    let head = false;
    const run = () => {
      const rows = (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (patch) for (const r of rows) Object.assign(r, patch);
      return rows;
    };
    const q: any = {
      select: (_c?: string, o?: { head?: boolean }) => { head = !!o?.head; return q; },
      update: (p: Row) => { patch = p; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      is: (c: string, v: null) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      not: (c: string, _op: string, v: null) => { filters.push((r) => (r[c] ?? null) !== v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      order: () => q,
      range: () => q, // Oct 2026: reads page with .range() (selectAll)
      limit: () => q,
      maybeSingle: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) => { const rows = run(); return resolve({ data: head ? null : rows, count: rows.length, error: null }); },
    };
    return q;
  };
  return { supabase: { from } };
});
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn() }));

// eslint-disable-next-line import/first
import { advanceTournamentWinner } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { getTournamentStandings } from '../controllers/features.controller';
// eslint-disable-next-line import/first
import * as standings from '../utils/standings';
// typed loosely so this file also compiles against the code before D-22 (its before-run then fails on behaviour)
const openKnockoutPlaces = standings.openKnockoutPlaces as unknown as (sizes: number[], q: number, direct?: number) => number;
const bestNextCount = standings.bestNextCount as unknown as (s: { bestThirds?: boolean; bestNext?: number }, sizes: number[], q: number, direct?: number) => number;


const T = 't1';
const g = (id: string, label: string, a: string, b: string, winner: string | null, sa = winner === a ? 1 : 0, sb = winner === b ? 1 : 0) =>
  ({ id, tournament_id: T, team_a_id: a, team_b_id: b, winner_team_id: winner, status: 'completed', voided_at: null, round: 0, group_label: label, next_match_id: null, score_summary: { A: { score: sa }, B: { score: sb } } });
const entry = (id: string, label: string | null, seed: number | null = null) => ({ tournament_id: T, team_id: id, group_label: label, status: 'approved', seed, entered_at: '2026-11-01', team: { id, name: id } });
const ko = (id: string, n: number) => ({ id, tournament_id: T, team_a_id: null, team_b_id: null, status: 'scheduled', round: 1, match_no: n, group_label: null, bracket: null, next_match_id: `sf${n >> 1}`, next_slot: n % 2 ? 'b' : 'a', voided_at: null, score_summary: {} });
// each group: x1 beats both, x2 beats x3. Second places: a2 by 3–0, b2 by 2–0, c2 and d2 by 1–0 (a2 and b2 best).
const group = (l: string, margin: number) => [g(`${l}12`, l.toUpperCase(), `${l}1`, `${l}2`, `${l}1`), g(`${l}13`, l.toUpperCase(), `${l}1`, `${l}3`, `${l}1`), g(`${l}23`, l.toUpperCase(), `${l}2`, `${l}3`, `${l}2`, margin, 0)];
const setup = (settings: Record<string, unknown> | null) => {
  db.sports = [{ id: 'sp', slug: 'football' }];
  db.tournaments = [{ id: T, sport_id: 'sp', status: 'live', format: 'groups_knockout', fixtures_generated: true, champion_team_id: null, tiebreaker_rules: [], num_groups: 4, group_size: 3, qualifiers_per_group: 1, settings }];
  db.tournament_entries = [entry('s1', null, 1), entry('s2', null, 2), ...['a', 'b', 'c', 'd'].flatMap((l) => [1, 2, 3].map((n) => entry(`${l}${n}`, l.toUpperCase())))];
  db.matches = [...group('a', 3), ...group('b', 2), ...group('c', 1), ...group('d', 1), ko('q0', 0), ko('q1', 1), ko('q2', 2), ko('q3', 3)];
};

describe('D-22 · open places count the seeds straight through', () => {
  test('4 groups × 1 through + 2 seeds → a knockout of 8 with 2 open places (was 0)', () => {
    expect(openKnockoutPlaces([3, 3, 3, 3], 1, 2)).toBe(2);
    expect(openKnockoutPlaces([4, 4, 3, 3], 1, 2)).toBe(2); // row 12 of the pair tests
    expect(bestNextCount({ bestThirds: true }, [3, 3, 3, 3], 1, 2)).toBe(2);
  });
  test('without seeds straight through nothing changes', () => {
    expect(openKnockoutPlaces([3, 3, 3], 2)).toBe(2);
    expect(openKnockoutPlaces([4, 4], 2, 0)).toBe(0);
    expect(bestNextCount({ bestThirds: true }, [3, 3, 3], 2)).toBe(2);
    expect(bestNextCount({ bestNext: 1 }, [3, 3, 3, 3], 1, 2)).toBe(1); // the organiser's number stays
  });
});

describe('D-22 · the knockout is seeded with the best next-placed in the open places', () => {
  test('no byes: the 2 seeds, 4 winners and the 2 best runners-up (a2, b2) fill the 4 quarter-finals', async () => {
    setup({ v: 1, bestThirds: true, directSeeds: 2 });
    await advanceTournamentWinner('d23');
    const qf = db.matches.filter((m) => m.round === 1);
    expect(qf.every((m) => m.team_a_id && m.team_b_id)).toBe(true);
    const inKO = new Set(qf.flatMap((m) => [m.team_a_id, m.team_b_id]));
    expect([...inKO].sort()).toEqual(['a1', 'a2', 'b1', 'b2', 'c1', 'd1', 's1', 's2']);
    expect(qf.some((m) => m.team_a_name === 'BYE' || m.team_b_name === 'BYE')).toBe(false);
  });
  test('off: the 2 open places stay byes (as before)', async () => {
    setup({ v: 1, directSeeds: 2 });
    await advanceTournamentWinner('d23');
    const inKO = new Set(db.matches.filter((m) => m.round === 1).flatMap((m) => [m.team_a_id, m.team_b_id]).filter(Boolean));
    expect([...inKO].sort()).toEqual(['a1', 'b1', 'c1', 'd1', 's1', 's2']);
  });
});

describe('D-22 · the table says how many best next-placed go through', () => {
  const table = async () => {
    const r: any = { statusCode: 200, body: null };
    r.status = (c: number) => { r.statusCode = c; return r; };
    r.json = (b: unknown) => { r.body = b; return r; };
    await getTournamentStandings({ params: { id: T }, query: {} } as any, r);
    return r.body;
  };
  test('best_next: place 2, count 2; a2 and b2 marked qualifying', async () => {
    setup({ v: 1, bestThirds: true, directSeeds: 2 });
    const body = await table();
    expect(body.best_next).toMatchObject({ place: 2, count: 2 });
    const q = new Set((body.standings as Array<{ teamId: string; qualified?: boolean }>).filter((r) => r.qualified).map((r) => r.teamId));
    expect([...q].sort()).toEqual(['a1', 'a2', 'b1', 'b2', 'c1', 'd1']);
  });
});

describe('L3 review DA S1 · a seed straight through who withdraws leaves a place to fill, not a bye', () => {
  // 4 groups of 3, top 2 through, 1 seed straight through: the draw made a bracket of 16 (8 + 1 → 16). The seed then
  // withdrew. The bracket is still 16: its 8 open places take the best next-placed (all 4 thirds), 4 byes remain.
  // (Counting from today's seeds said pow2(8) − 8 = 0: no third went through and 8 byes stayed.)
  const third = (l: string) => [g(`${l}12`, l.toUpperCase(), `${l}1`, `${l}2`, `${l}1`), g(`${l}13`, l.toUpperCase(), `${l}1`, `${l}3`, `${l}1`), g(`${l}23`, l.toUpperCase(), `${l}2`, `${l}3`, `${l}2`)];
  const setup16 = () => {
    db.sports = [{ id: 'sp', slug: 'football' }];
    db.tournaments = [{ id: T, sport_id: 'sp', status: 'live', format: 'groups_knockout', fixtures_generated: true, champion_team_id: null, tiebreaker_rules: [], num_groups: 4, group_size: 3, qualifiers_per_group: 2, settings: { v: 1, bestThirds: true, directSeeds: 1 } }];
    db.tournament_entries = [{ ...entry('s1', null, 1), status: 'withdrawn' }, ...['a', 'b', 'c', 'd'].flatMap((l) => [1, 2, 3].map((n) => entry(`${l}${n}`, l.toUpperCase())))];
    db.matches = [...['a', 'b', 'c', 'd'].flatMap(third), ...Array.from({ length: 8 }, (_, i) => ko(`r${i}`, i))];
  };
  test('seeding: the 8 qualifiers and all 4 thirds are in; 4 byes', async () => {
    setup16();
    await advanceTournamentWinner('d23');
    const r1 = db.matches.filter((m) => m.round === 1);
    const inKO = new Set(r1.flatMap((m) => [m.team_a_id, m.team_b_id]).filter(Boolean));
    expect(inKO.size).toBe(12);
    for (const t of ['a3', 'b3', 'c3', 'd3']) expect(inKO.has(t)).toBe(true);
    expect(inKO.has('s1')).toBe(false);
  });
  test('the table: best_next counts the 4 places the thirds can take (the bracket\'s open places)', async () => {
    setup16();
    const body = await table2();
    expect(body.best_next).toMatchObject({ place: 3, count: 4 }); // 8 open places, 4 thirds
    const q = new Set((body.standings as Array<{ teamId: string; qualified?: boolean }>).filter((r) => r.qualified).map((r) => r.teamId));
    for (const t of ['a3', 'b3', 'c3', 'd3']) expect(q.has(t)).toBe(true);
  });
  const table2 = async () => {
    const r: any = { statusCode: 200, body: null };
    r.status = (c: number) => { r.statusCode = c; return r; };
    r.json = (b: unknown) => { r.body = b; return r; };
    await getTournamentStandings({ params: { id: T }, query: {} } as any, r);
    return r.body;
  };
});
