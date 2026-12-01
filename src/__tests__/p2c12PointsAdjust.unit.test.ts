/** P2C-12 (Dipak, 1 Dec 2026) · organiser points adjustments: in the table's points and order, never in head to head. */
import { pointsAdjustMap, pointAdjustRefusal } from '../utils/tournamentSettings';
import { rankTeams, computeStats, withPointsAdjust, bestPlacedAcrossGroups, DEFAULT_POINTS, type GMatch } from '../utils/standings';

const win = (w: string, l: string): GMatch => ({ team_a_id: w, team_b_id: l, winner_team_id: w, status: 'completed', score_summary: {} });

test('each team’s total; zero and junk left out', () => {
  const m = pointsAdjustMap({ pointAdjustments: [
    { id: '1', team_id: 'A', points: -2, reason: 'x', at: '' }, { id: '2', team_id: 'A', points: -1, reason: 'x', at: '' },
    { id: '3', team_id: 'B', points: 2, reason: 'x', at: '' }, { id: '4', team_id: 'B', points: -2, reason: 'x', at: '' },
    { id: '5', team_id: 'C', points: 'lots' as never, reason: 'x', at: '' }, { id: '6', team_id: '', points: 3, reason: 'x', at: '' },
  ] });
  expect([...m.entries()]).toEqual([['A', -3]]);
  expect(pointsAdjustMap(null).size).toBe(0);
});

test('refusals: whole or half points, not 0; a reason', () => {
  expect(pointAdjustRefusal(-2, 'Ineligible player')).toBeNull();
  expect(pointAdjustRefusal(0.5, 'Slow over rate')).toBeNull();
  expect(pointAdjustRefusal(0, 'x y z')).not.toBeNull();
  expect(pointAdjustRefusal(0.3, 'x y z')).not.toBeNull();
  expect(pointAdjustRefusal('2' as never, 'x y z')).not.toBeNull();
  expect(pointAdjustRefusal(2, '  ')).not.toBeNull();
  expect(pointAdjustRefusal(2, 'a'.repeat(301))).not.toBeNull();
});

// A beat B, B beat C, C beat A — each 3 pts; A deducted 2 → last; head to head between B and C unchanged.
const cyc = [win('A', 'B'), win('B', 'C'), win('C', 'A'), win('A', 'D'), win('B', 'D'), win('C', 'D')];
test('a deduction moves the team down the order', () => {
  const plain = rankTeams(['A', 'B', 'C', 'D'], cyc, ['points'], DEFAULT_POINTS);
  expect(plain[3]).toBe('D');
  const adj = rankTeams(['A', 'B', 'C', 'D'], cyc, ['points'], DEFAULT_POINTS, { adjust: new Map([['A', -2]]) });
  expect(adj.slice(2)).toEqual(['A', 'D']);
  const up = rankTeams(['A', 'B', 'C', 'D'], cyc, ['points'], DEFAULT_POINTS, { adjust: new Map([['D', 7]]) });
  expect(up[0]).toBe('D');
});

test('head to head reads results only (an adjustment never enters the mini-table)', () => {
  const ms = [win('B', 'C'), win('C', 'A'), win('A', 'B'), win('B', 'D'), win('C', 'D')];
  // B: 6, C: 6, A: 3. Adjust C +0.5 and B +0.5 → still level, head to head (B beat C) decides
  const order = rankTeams(['A', 'B', 'C', 'D'], ms, ['points', 'head_to_head'], DEFAULT_POINTS, { adjust: new Map([['B', 0.5], ['C', 0.5]]) });
  expect(order.slice(0, 2)).toEqual(['B', 'C']);
});

test('withPointsAdjust copies — the caller’s figures are never adjusted twice', () => {
  const st = computeStats(['A', 'B'], [win('A', 'B')], undefined, DEFAULT_POINTS);
  const adj = withPointsAdjust(st, new Map([['A', -3]]));
  expect(adj.get('A')!.points).toBe(0);
  expect(st.get('A')!.points).toBe(3);
  expect(withPointsAdjust(st, new Map())).toBe(st);
});

test('best next-placed across groups uses the adjusted points', () => {
  const groups = [['A1', 'A2'], ['B1', 'B2']];
  const st = computeStats(['A1', 'A2', 'B1', 'B2'], [win('A1', 'A2'), win('B1', 'B2')], undefined, DEFAULT_POINTS);
  // second places: A2 0 pts, B2 0 pts → B2 deducted 1 → A2
  expect(bestPlacedAcrossGroups(groups, 1, 1, st, ['points'], { adjust: new Map([['B2', -1]]) })).toEqual(['A2']);
  expect(bestPlacedAcrossGroups(groups, 1, 1, st, ['points'], { adjust: new Map([['A2', -1]]) })).toEqual(['B2']);
});
