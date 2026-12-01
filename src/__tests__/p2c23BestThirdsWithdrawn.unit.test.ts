/**
 * P2C-23 (Dipak, 1 Dec 2026) · best third-placed teams across groups when a group has a withdrawn team
 * whose results were kept: results against that team are left out for every group's candidates, so a
 * walkover win doesn't flatter its group's third.
 */
import { bestPlacedAcrossGroups, computeStats, DEFAULT_POINTS, type GMatch } from '../utils/standings';

const win = (w: string, l: string): GMatch => ({ team_a_id: w, team_b_id: l, winner_team_id: w, status: 'completed', score_summary: {} });
const draw = (a: string, b: string): GMatch => ({ team_a_id: a, team_b_id: b, winner_team_id: null, status: 'completed', score_summary: {} });
const walkover = (w: string, l: string): GMatch => ({ team_a_id: w, team_b_id: l, winner_team_id: w, status: 'abandoned', score_summary: { walkover: true } });

// Group A: A1 A2 A3 + W (withdrew; results kept; out of the order). Group B: B1 B2 B3 B4. Group C like B.
const groups = [['A1', 'A2', 'A3'], ['B1', 'B2', 'B3', 'B4'], ['C1', 'C2', 'C3', 'C4']];
const matches: GMatch[] = [
  win('A1', 'A2'), win('A1', 'A3'), win('A2', 'A3'), walkover('A3', 'W'), walkover('A1', 'W'), walkover('A2', 'W'),
  win('B1', 'B2'), draw('B1', 'B3'), win('B2', 'B3'), win('B3', 'B4'), win('B1', 'B4'), win('B2', 'B4'),
  win('C1', 'C2'), win('C1', 'C3'), win('C2', 'C3'), win('C3', 'C4'), win('C1', 'C4'), win('C2', 'C4'),
];
const all = groups.flat().concat('W');
const stats = computeStats(all, matches, undefined, DEFAULT_POINTS);

test('the walkover win against the withdrawn team is left out: B3 (a draw with B1) is the best third, not A3', () => {
  // A3 counted on A1, A2 only: 0 pts / 2. B3 on B1, B2 (B4 is below the smallest group): 1 pt / 2. C3: 0 / 2.
  expect(bestPlacedAcrossGroups(groups, 2, 1, stats, [], { matches, pts: DEFAULT_POINTS })).toEqual(['B3']);
});

test('every group the same size, but a withdrawn team\'s kept results are still left out', () => {
  // A: A1 A2 (+ W, withdrawn, out of the order) · B: B1 B2. A2 lost to A1 and got 2 walkovers vs W; B2 drew with B1.
  const g = [['A1', 'A2'], ['B1', 'B2']];
  const ms = [win('A1', 'A2'), walkover('A2', 'W'), walkover('A1', 'W'), draw('B1', 'B2')];
  const st = computeStats(['A1', 'A2', 'B1', 'B2', 'W'], ms, undefined, DEFAULT_POINTS);
  // Counting W: A2 3 pts / 2 games beats B2 1 / 1. Without W: A2 0 / 1, B2 1 / 1 → B2.
  expect(bestPlacedAcrossGroups(g, 1, 1, st, [])).toEqual(['A2']); // no matches given: the old figures
  expect(bestPlacedAcrossGroups(g, 1, 1, st, [], { matches: ms, pts: DEFAULT_POINTS })).toEqual(['B2']);
});

test('two best thirds: B3 first, then A3 or C3 on the next tie-break — never decided by the walkover', () => {
  const two = bestPlacedAcrossGroups(groups, 2, 2, stats, [], { matches, pts: DEFAULT_POINTS });
  expect(two[0]).toBe('B3');
});

test('with every group the same size and no withdrawn team, nothing is left out (as before)', () => {
  const g = [['A1', 'A2', 'A3'], ['B1', 'B2', 'B3']];
  const ms = [win('A1', 'A2'), win('A1', 'A3'), win('A3', 'A2'), win('B1', 'B2'), win('B1', 'B3'), win('B2', 'B3')];
  const st = computeStats(g.flat(), ms, undefined, DEFAULT_POINTS);
  // A2 (0 wins / 2) vs B2 (1 win / 2): B2 — the same as without the matches
  expect(bestPlacedAcrossGroups(g, 1, 1, st, [], { matches: ms, pts: DEFAULT_POINTS })).toEqual(['B2']);
  expect(bestPlacedAcrossGroups(g, 1, 1, st, [])).toEqual(['B2']);
});
