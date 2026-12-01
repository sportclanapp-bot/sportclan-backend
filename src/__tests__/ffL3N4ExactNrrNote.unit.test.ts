/**
 * E64 FINAL FIXES · L3 FF-N4: two rows can show the same net run rate (3 decimals, Dipak's
 * rule) and still be in order, because the exact rate decides (option A). The server now
 * says which: rankTeamsDetailed's `byExactNrr` (neighbours that show the same figure but
 * were ordered by the exact rate), the standings' `nrr_exact_order` per group, and the
 * best next-placed cut's `exact_nrr` — so the table can say "level to 3 decimals, ordered
 * by the exact rate" instead of showing a tie decided by hidden digits.
 */
type Row = Record<string, any>;
const db: Record<string, Row[]> = { tournaments: [], matches: [], tournament_entries: [], sports: [], match_events: [] };
jest.mock('../utils/supabase', () => {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let head = false;
    const run = () => (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
    const q: any = {
      select: (_c?: string, o?: { head?: boolean }) => { head = !!o?.head; return q; },
      update: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      is: (c: string, v: null) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      not: (c: string, _op: string, v: null) => { filters.push((r) => (r[c] ?? null) !== v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      order: () => q, range: () => q, limit: () => q,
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
import { getTournamentStandings } from '../controllers/features.controller';
// eslint-disable-next-line import/first
import { rankTeamsDetailed, bestPlacedAcrossGroups, computeStats, type BestPlacedWhy } from '../utils/standings';

const pts = { win: 2, draw: 1, loss: 0 } as never;
type Side = [runs: number, balls: number];
const ss = (A: Side, B: Side) => ({ A: { runs: A[0], score: A[0], balls: A[1], wickets: 3, all_out: false }, B: { runs: B[0], score: B[0], balls: B[1], wickets: 3, all_out: false } });
const cm = (a: string, b: string, w: string, A: Side, B: Side) => ({ team_a_id: a, team_b_id: b, winner_team_id: w, status: 'completed', overs: 20, score_summary: ss(A, B) });
// X beat Z: +1.26149… / −1.26149…; Y beat W: +1.26146… / −1.26146…. All show ±1.261.
const close = [cm('X', 'Z', 'X', [156, 112], [136, 115]), cm('Y', 'W', 'Y', [146, 115], [125, 118])];
/** byExactNrr, read without its type (it is new). */
const runsOf = (d: unknown) => (d as { byExactNrr?: string[][] }).byExactNrr;

describe('rankTeamsDetailed · byExactNrr', () => {
  it('X over Y and W over Z: each pair shows the same figure, ordered by the exact rate', () => {
    const d = rankTeamsDetailed(['W', 'X', 'Y', 'Z'], close as never[], undefined, pts);
    expect(d.order).toEqual(['X', 'Y', 'W', 'Z']);
    expect(runsOf(d)).toEqual([['X', 'Y'], ['W', 'Z']]);
  });
  it('rates exactly equal (level on NRR, run difference decides): not reported', () => {
    const eq = [cm('A', 'C', 'A', [60, 60], [50, 60]), cm('B', 'D', 'B', [120, 120], [100, 120])];
    expect(runsOf(rankTeamsDetailed(['A', 'B', 'C', 'D'], eq as never[], ['nrr', 'score_diff'], pts))).toEqual([]);
  });
  it('different figures (+1.261 v +1.250): not reported', () => {
    const ms = [cm('X', 'Z', 'X', [156, 112], [136, 115]), cm('Y', 'W', 'Y', [150, 120], [125, 120])];
    expect(runsOf(rankTeamsDetailed(['W', 'X', 'Y', 'Z'], ms as never[], ['nrr'], pts))).toEqual([]);
  });
});

describe('best next-placed · cut.exact_nrr', () => {
  const ms = [cm('g1', 'X', 'g1', [146, 115], [125, 118]), cm('h1', 'Y', 'h1', [156, 112], [136, 115]), cm('k1', 'V', 'k1', [150, 120], [100, 120])];
  const stats = computeStats(['g1', 'X', 'h1', 'Y', 'k1', 'V'], ms as never[], undefined, pts);
  it('both show −1.261: the cut says the exact rate decided', () => {
    const why: BestPlacedWhy = {};
    expect(bestPlacedAcrossGroups([['g1', 'X'], ['h1', 'Y']], 1, 1, stats, undefined, {}, why)).toEqual(['X']);
    expect(why.cut).toEqual({ in: 'X', out: 'Y', by: 'score_rate', exact_nrr: true });
  });
  it('different figures (−1.261 v −2.5): a plain net-run-rate cut', () => {
    const why: BestPlacedWhy = {};
    expect(bestPlacedAcrossGroups([['g1', 'X'], ['k1', 'V']], 1, 1, stats, undefined, {}, why)).toEqual(['X']);
    expect(why.cut).toEqual({ in: 'X', out: 'V', by: 'score_rate' });
  });
});

describe('the standings: nrr_exact_order', () => {
  const T = 'tn4';
  const row = (id: string, m: ReturnType<typeof cm>) => ({ id, tournament_id: T, voided_at: null, group_label: null, round: 1, next_match_id: null, ...m });
  const standings = async () => {
    const r: any = { statusCode: 200, body: null, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
    await getTournamentStandings({ params: { id: T }, query: {} } as any, r);
    return r.body;
  };
  beforeEach(() => {
    db.tournaments = [{ id: T, sport_id: 'cr', format: 'league', tiebreaker_rules: [], qualifiers_per_group: 2, settings: {} }];
    db.sports = [{ id: 'cr', slug: 'cricket' }];
    db.tournament_entries = ['W', 'X', 'Y', 'Z'].map((id) => ({ tournament_id: T, team_id: id, status: 'approved', group_label: null, team: { id, name: `Team ${id}`, short_name: null } }));
  });
  it('a cricket league: both pairs, in table order; every row still shows its 3 decimals', async () => {
    db.matches = close.map((m, i) => row(`m${i}`, m));
    const b = await standings();
    expect(b.standings.map((r: any) => r.team_id ?? r.teamId)).toEqual(['X', 'Y', 'W', 'Z']);
    expect(b.standings.map((r: any) => r.nrr)).toEqual([1.261, 1.261, -1.261, -1.261]);
    expect(b.nrr_exact_order).toEqual([{ group: null, team_ids: ['X', 'Y'] }, { group: null, team_ids: ['W', 'Z'] }]);
  });
  it('a withdrawn team is not named (it sits at the bottom)', async () => {
    db.matches = close.map((m, i) => row(`m${i}`, m));
    db.tournament_entries.find((e) => e.team_id === 'Z')!.status = 'withdrawn';
    expect((await standings()).nrr_exact_order).toEqual([{ group: null, team_ids: ['X', 'Y'] }]);
  });
  it('figures that differ: no field (an older app reads nothing new)', async () => {
    db.matches = [row('m0', cm('X', 'Z', 'X', [156, 112], [136, 115])), row('m1', cm('Y', 'W', 'Y', [150, 120], [125, 120]))];
    expect((await standings()).nrr_exact_order).toBeUndefined();
  });
});
