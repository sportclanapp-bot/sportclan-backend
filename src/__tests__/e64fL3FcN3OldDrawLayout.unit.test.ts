/**
 * E64 final L3 FC-N3: item 42 changed where a moved bye sits. A groups → knockout tournament drawn BEFORE it, with one
 * group plus seeds straight into the knockout, stored its first round's names the old way — "Winner A v BYE |
 * Deccan v Runner-up A" — and, when the group finished, its teams were placed the new way (Deccan v A2 first, A1's
 * bye second): the draw shown changed. Now the old names keep the old places; a draw named the new way, or any
 * other, follows item 42. Stored rows aren't rewritten. In-memory Supabase, as the D-25 test.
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

const T = 't1';
const g = (id: string, a: string, b: string, winner: string) =>
  ({ id, tournament_id: T, team_a_id: a, team_b_id: b, winner_team_id: winner, status: 'completed', voided_at: null, round: 0, group_label: 'A', next_match_id: null, score_summary: { A: { score: winner === a ? 2 : 0 }, B: { score: winner === b ? 2 : 0 } } });
const entry = (id: string, label: string | null, seed: number | null = null) => ({ tournament_id: T, team_id: id, group_label: label, status: 'approved', seed, entered_at: '2026-11-01', team: { id, name: id === 'd1' ? 'Deccan' : id } });
const ko = (id: string, n: number, a: string, b: string) => ({ id, tournament_id: T, team_a_id: null, team_b_id: null, team_a_name: a, team_b_name: b, status: 'scheduled', round: 1, match_no: n, group_label: null, bracket: null, next_match_id: 'f', next_slot: n % 2 ? 'b' : 'a', voided_at: null, score_summary: {} });
const seed = (names: Array<[string, string]>) => {
  db.sports = [{ id: 'sp', slug: 'football' }];
  db.tournaments = [{ id: T, sport_id: 'sp', status: 'live', format: 'groups_knockout', fixtures_generated: true, champion_team_id: null, tiebreaker_rules: [], num_groups: 1, group_size: 3, qualifiers_per_group: 2, settings: { v: 1, directSeeds: 1 } }];
  db.tournament_entries = [entry('a1', 'A'), entry('a2', 'A'), entry('a3', 'A'), entry('d1', null, 1)];
  db.matches = [g('g1', 'a1', 'a2', 'a1'), g('g2', 'a1', 'a3', 'a1'), g('g3', 'a2', 'a3', 'a2'), ko('k0', 0, ...names[0]!), ko('k1', 1, ...names[1]!),
    { id: 'f', tournament_id: T, round: 2, match_no: 0, group_label: null, bracket: null, team_a_id: null, team_b_id: null, status: 'scheduled', voided_at: null, score_summary: {} }];
};
const round1 = () => db.matches.filter((m) => m.round === 1).sort((x, y) => x.match_no - y.match_no).map((m) => [m.team_a_id ?? null, m.team_b_id ?? null]);

test('drawn before item 42 ("Winner A v BYE | Deccan v Runner-up A"): A1 takes the first match\'s bye, Deccan v A2 the second, as shown', async () => {
  seed([['Winner A', 'BYE'], ['Deccan', 'Runner-up A']]);
  await advanceTournamentWinner('g3');
  expect(round1()).toEqual([['a1', null], ['d1', 'a2']]);
});

test('drawn after item 42 ("Deccan v Runner-up A | Winner A v BYE"): placed the new way, as shown', async () => {
  seed([['Deccan', 'Runner-up A'], ['Winner A', 'BYE']]);
  await advanceTournamentWinner('g3');
  expect(round1()).toEqual([['d1', 'a2'], ['a1', null]]);
});

test('names that match neither layout (e.g. renamed since): the new way', async () => {
  seed([['TBD', 'TBD'], ['TBD', 'TBD']]);
  await advanceTournamentWinner('g3');
  expect(round1()).toEqual([['d1', 'a2'], ['a1', null]]);
});
