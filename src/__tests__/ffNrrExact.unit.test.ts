/**
 * E64 FINAL FIXES · FF-NRR (Dipak, 1 Dec 2026, option A): net run rate is worked out
 * exactly in whole balls — 6·(runs for·balls bowled − runs against·balls faced) /
 * (balls faced·balls bowled) — and that exact value orders the table, its tie-breaks
 * and the best next-placed teams across groups. The 3-decimal figure is for display,
 * rounded half away from zero. Before, overs were summed as floating-point fractions,
 * the figure was rounded with toFixed, and the ROUNDED figure ordered the table: an
 * exact 2.3125 showed 2.312, and two different rates that round alike were level.
 */
import { computeStats, rankTeams, rankTeamsDetailed, bestPlacedAcrossGroups, netRunRate, type BestPlacedWhy } from '../utils/standings';

const pts = { win: 2, draw: 1, loss: 0 } as never;
type Side = { runs: number; balls: number };
/** A completed 20-over match, nobody all out (the score is the runs, as the scorer saves it). */
const cm = (a: string, b: string, w: string | null, A: Side, B: Side) => ({
  team_a_id: a, team_b_id: b, winner_team_id: w, status: 'completed', overs: 20,
  score_summary: { A: { ...A, score: A.runs, wickets: 3, all_out: false }, B: { ...B, score: B.runs, wickets: 3, all_out: false } },
});

describe('FF-NRR · display: the exact value, half away from zero, 3 decimals', () => {
  // X 35 off 28 balls (4.4 overs) = 7.5 an over; Y 83 off 96 balls (16 overs) = 5.1875.
  // X: 7.5 − 5.1875 = +2.3125 exactly; Y: −2.3125 exactly.
  const halfWay = [cm('X', 'Y', 'Y', { runs: 35, balls: 28 }, { runs: 83, balls: 96 })];

  it('an exact +2.3125 shows +2.313 (it showed 2.312)', () => {
    expect(computeStats(['X', 'Y'], halfWay as never[], undefined, pts).get('X')!.nrr).toBe(2.313);
  });
  it('an exact −2.3125 shows −2.313 (away from zero; it showed −2.312)', () => {
    expect(computeStats(['X', 'Y'], halfWay as never[], undefined, pts).get('Y')!.nrr).toBe(-2.313);
  });
  it('the same from the organiser\'s flat overs in o.b notation (4.4 and 16 overs)', () => {
    const flat = [{ team_a_id: 'X', team_b_id: 'Y', winner_team_id: 'Y', status: 'completed', overs: 20,
      score_summary: { team_a_score: '35/3', team_a_overs: '4.4', team_b_score: '83/3', team_b_overs: '16' } }];
    const t = computeStats(['X', 'Y'], flat as never[], undefined, pts);
    expect([t.get('X')!.nrr, t.get('Y')!.nrr]).toEqual([2.313, -2.313]);
  });
  it('another negative half-way (−8.7625 → −8.763) and a small positive one (0.0375 → 0.038)', () => {
    // P 53 off 60, Q 150 off 64: P = 5.3 − 14.0625 = −8.7625. R 141 off 60, S 150 off 64: R = 14.1 − 14.0625 = 0.0375.
    const t = computeStats(['P', 'Q', 'R', 'S'], [
      cm('P', 'Q', 'Q', { runs: 53, balls: 60 }, { runs: 150, balls: 64 }),
      cm('R', 'S', 'S', { runs: 141, balls: 60 }, { runs: 150, balls: 64 }),
    ] as never[], undefined, pts);
    expect([t.get('P')!.nrr, t.get('Q')!.nrr, t.get('R')!.nrr, t.get('S')!.nrr]).toEqual([-8.763, 8.763, 0.038, -0.038]);
  });
  it('netRunRate on a row: the same rule', () => {
    expect(netRunRate({ runsScored: 35, oversFaced: 28 / 6, runsConceded: 83, oversBowled: 16 })).toBe(2.313);
    expect(netRunRate({ runsScored: 83, oversFaced: 16, runsConceded: 35, oversBowled: 28 / 6 })).toBe(-2.313);
    expect(netRunRate({ runsScored: 300, oversFaced: 40, runsConceded: 250, oversBowled: 40 })).toBe(1.25);
    expect(netRunRate({ runsScored: 0, oversFaced: 0, runsConceded: 0, oversBowled: 0 })).toBeNull();
  });
});

describe('FF-NRR · order and tie-breaks: the exact value', () => {
  // X beat Z: 156 off 112 balls v 136 off 115 → +1.26149…; Y beat W: 146 off 115 v 125 off 118 → +1.26146….
  // Both show +1.261; X's is higher. Run difference: X +20, Y +21. X and Y never met.
  const close = [
    cm('X', 'Z', 'X', { runs: 156, balls: 112 }, { runs: 136, balls: 115 }),
    cm('Y', 'W', 'Y', { runs: 146, balls: 115 }, { runs: 125, balls: 118 }),
  ];
  const ids = ['W', 'X', 'Y', 'Z'];

  it('the two rates show the same 3 decimals', () => {
    const t = computeStats(ids, close as never[], undefined, pts);
    expect([t.get('X')!.nrr, t.get('Y')!.nrr, t.get('Z')!.nrr, t.get('W')!.nrr]).toEqual([1.261, 1.261, -1.261, -1.261]);
  });
  it.each([[undefined], [['nrr', 'score_diff']], [['points', 'nrr', 'score_diff', 'score_scored']]])('%j: X (the higher exact rate) above Y (the bigger run difference)', (rules) => {
    expect(rankTeams(ids, close as never[], rules as never, pts)).toEqual(['X', 'Y', 'W', 'Z']);
  });
  it('not reported level', () => {
    expect(rankTeamsDetailed(ids, close as never[], ['nrr'], pts).level).toEqual([]);
  });
  it('rates exactly equal are level on NRR and go on to run difference', () => {
    // A: 60 off 60 v 50 off 60 → 1.0, diff +10 · B: 120 off 120 v 100 off 120 → 1.0, diff +20.
    const eq = [
      cm('A', 'C', 'A', { runs: 60, balls: 60 }, { runs: 50, balls: 60 }),
      cm('B', 'D', 'B', { runs: 120, balls: 120 }, { runs: 100, balls: 120 }),
    ];
    const t = computeStats(['A', 'B', 'C', 'D'], eq as never[], undefined, pts);
    expect([t.get('A')!.nrr, t.get('B')!.nrr]).toEqual([1, 1]);
    expect(rankTeams(['A', 'B', 'C', 'D'], eq as never[], ['nrr', 'score_diff'], pts).slice(0, 2)).toEqual(['B', 'A']);
    // …and with nothing after NRR, level (placed by team id) and reported so.
    const d = rankTeamsDetailed(['B', 'A'], eq as never[], ['nrr'], pts);
    expect(d.order).toEqual(['A', 'B']);
    expect(d.level).toEqual([['A', 'B']]);
  });
});

describe('FF-NRR · best next-placed across groups: the exact value', () => {
  // Second place in each group. X lost to g1: X 125 off 118 v 146 off 115 → −1.26146…, diff −21.
  // Y lost to h1: Y 136 off 115 v 156 off 112 → −1.26149…, diff −20. Both show −1.261; X's is higher.
  const ms = [
    cm('g1', 'X', 'g1', { runs: 146, balls: 115 }, { runs: 125, balls: 118 }),
    cm('h1', 'Y', 'h1', { runs: 156, balls: 112 }, { runs: 136, balls: 115 }),
  ];
  const stats = computeStats(['g1', 'X', 'h1', 'Y'], ms as never[], undefined, pts);
  const groups = [['g1', 'X'], ['h1', 'Y']];

  it('both show −1.261', () => {
    expect([stats.get('X')!.nrr, stats.get('Y')!.nrr]).toEqual([-1.261, -1.261]);
  });
  it.each([[undefined], [['nrr', 'score_diff']]])('%j: X goes through, on net run rate', (rules) => {
    const why: BestPlacedWhy = {};
    expect(bestPlacedAcrossGroups(groups, 1, 1, stats, rules as never, {}, why)).toEqual(['X']);
    // FF-L3-N4 (pin moved): and it says both show the same 3 decimals — the exact rate decided.
    expect(why.cut).toEqual({ in: 'X', out: 'Y', by: 'score_rate', exact_nrr: true });
  });
  it('the order of both, best first', () => {
    expect(bestPlacedAcrossGroups(groups, 1, 2, stats, undefined)).toEqual(['X', 'Y']);
  });
});
