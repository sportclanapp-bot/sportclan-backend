/**
 * E64 decisions D-25 (G2-004, Dipak 30 Nov 2026): group mates are kept apart in knockout round 1 after a
 * withdrawal — the bye moves to the clashing match's top seed instead of two teams of one group meeting at once
 * (tournament row 1 of the pair tests: 2 groups of 2, top 2 through, group B's second team withdrew → round 1
 * was "B1 v BYE | A1 v A2"). In-memory Supabase, as build4_5BestThirds.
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
import { crossGroupFirstRound } from '../utils/koFirstRound';

const t = (id: string) => ({ id, name: id });
const grp = (id: string) => id[0];
const pairs = (r: Array<{ a: { id: string } | null; b: { id: string } | null }>) => r.map((m) => [m.a?.id ?? null, m.b?.id ?? null]);

describe('D-25 · crossGroupFirstRound moves a bye to mend a clash no swap can', () => {
  // E64 final item 42: the top seeds keep their slots — A1 stays put with the bye, A2 moves to B1's slot.
  test('B1 (seed 1) has the bye, A1 v A2 → A1 takes the bye, B1 v A2', () => {
    const seedOf = (id: string) => ({ b1: 1, a1: 2, a2: 3 } as Record<string, number>)[id];
    expect(pairs(crossGroupFirstRound([{ a: t('b1'), b: null }, { a: t('a1'), b: t('a2') }], grp, seedOf))).toEqual([['b1', 'a2'], ['a1', null]]);
  });
  test('with two byes the lowest-seeded holder gives its bye up; the top seed keeps it', () => {
    const seedOf = (id: string) => ({ c1: 1, b1: 2, a1: 3, a2: 4 } as Record<string, number>)[id];
    const out = crossGroupFirstRound([{ a: t('c1'), b: null }, { a: t('a1'), b: t('a2') }, { a: t('b1'), b: null }], grp, seedOf);
    expect(pairs(out)).toEqual([['c1', null], ['a1', null], ['b1', 'a2']]);
  });
  test('a bye that can\'t mend it (its holder is of the same group) is left alone; a plain swap still comes first', () => {
    expect(pairs(crossGroupFirstRound([{ a: t('a3'), b: null }, { a: t('a1'), b: t('a2') }], grp))).toEqual([['a3', null], ['a1', 'a2']]);
    expect(pairs(crossGroupFirstRound([{ a: t('a1'), b: t('a2') }, { a: t('b1'), b: t('b2') }, { a: t('c1'), b: null }], grp))).toEqual([['a1', 'b2'], ['b1', 'a2'], ['c1', null]]);
  });
  test('no clash: byes stay where they are', () => {
    const r = [{ a: t('a1'), b: null }, { a: t('b1'), b: t('a2') }];
    expect(crossGroupFirstRound(r, grp)).toEqual(r);
  });
});

const T = 't1';
const g = (id: string, label: string, a: string, b: string, winner: string | null, sa = winner === a ? 1 : 0, sb = winner === b ? 1 : 0) =>
  ({ id, tournament_id: T, team_a_id: a, team_b_id: b, winner_team_id: winner, status: 'completed', voided_at: null, round: 0, group_label: label, next_match_id: null, score_summary: { A: { score: sa }, B: { score: sb } } });
const entry = (id: string, label: string, status = 'approved') => ({ tournament_id: T, team_id: id, group_label: label, status, team: { id, name: id } });
const ko = (id: string, n: number) => ({ id, tournament_id: T, team_a_id: null, team_b_id: null, status: 'scheduled', round: 1, match_no: n, group_label: null, bracket: null, next_match_id: 'f', next_slot: n % 2 ? 'b' : 'a', voided_at: null, score_summary: {} });

describe('D-25 · seeding after a withdrawal (tournament row 1)', () => {
  // Group A: z1, z2; group B: b1 and b2 (withdrawn). With B down to one team the groups' winners can't be compared
  // on results (PB7: only games against teams placed within the smallest group count), so the team id decides —
  // b1 is seed 1, as U19 Women 01 was in the pair-test row: before D-25 round 1 was "b1 v BYE | z1 v z2".
  test('2 groups of 2, top 2, B2 withdrawn: z1 (A\'s winner) has the bye, b1 v z2 — the group mates don\'t meet', async () => {
    db.sports = [{ id: 'sp', slug: 'football' }];
    db.tournaments = [{ id: T, sport_id: 'sp', status: 'live', format: 'groups_knockout', fixtures_generated: true, champion_team_id: null, tiebreaker_rules: [], num_groups: 2, group_size: 2, qualifiers_per_group: 2, settings: { v: 1 } }];
    db.tournament_entries = [entry('z1', 'A'), entry('z2', 'A'), entry('b1', 'B'), entry('b2', 'B', 'withdrawn')];
    db.matches = [g('z12', 'A', 'z1', 'z2', 'z1', 2, 0), g('b12', 'B', 'b1', 'b2', 'b1', 1, 0), ko('k0', 0), ko('k1', 1), { id: 'f', tournament_id: T, round: 2, match_no: 0, group_label: null, bracket: null, team_a_id: null, team_b_id: null, status: 'scheduled', voided_at: null, score_summary: {} }];
    await advanceTournamentWinner('z12');
    const r1 = db.matches.filter((m) => m.round === 1).sort((x, y) => x.match_no - y.match_no).map((m) => [m.team_a_id ?? null, m.team_b_id ?? null]);
    const played = r1.find((m) => m[0] && m[1])!;
    expect([...played].sort()).toEqual(['b1', 'z2']);
    expect(r1.find((m) => !(m[0] && m[1]))!.filter(Boolean)).toEqual(['z1']);
  });
});
