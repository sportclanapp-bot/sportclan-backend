/** FB-209 (football kit, 8 Dec 2026) · the walkover's table effect on the server: 3 / 5 / any whole number counts in points and goal difference; `walkoverGoalsOf` the same as the app. */
import { computeStats, rankTeams, type GMatch } from '../utils/standings';
import { walkoverGoalsOf } from '../utils/matchRules';

const wo = (winner: 'A' | 'B', goals: number): GMatch => ({
  team_a_id: 'X', team_b_id: 'Y', winner_team_id: winner === 'A' ? 'X' : 'Y', status: 'completed',
  score_summary: { walkover: true, team_a_score: winner === 'A' ? goals : 0, team_b_score: winner === 'B' ? goals : 0 },
});
const played = (a: number, b: number): GMatch => ({ team_a_id: 'X', team_b_id: 'Z', winner_team_id: a > b ? 'X' : b > a ? 'Z' : null, status: 'completed', score_summary: { team_a_score: a, team_b_score: b } });

test.each([3, 5, 7, 12])('a %i–0 walkover: 3 points, +%i goal difference to the side that turned up, a loss and −%i to the other', (g) => {
  const t = computeStats(['X', 'Y'], [wo('A', g)]);
  expect(t.get('X')).toMatchObject({ played: 1, won: 1, points: 3, scored: g, conceded: 0, diff: g });
  expect(t.get('Y')).toMatchObject({ played: 1, lost: 1, points: 0, scored: 0, conceded: g, diff: -g });
});
test('the walkover goals add to the goal difference the table ranks on', () => {
  // X beat Y by walkover (5–0) and lost to Z 0–2: X and Z are level on 3 points; X's goal difference is +3, Z's +2
  const ms = [wo('A', 5), played(0, 2)];
  const t = computeStats(['X', 'Y', 'Z'], ms);
  expect([t.get('X')!.points, t.get('X')!.diff, t.get('Z')!.points, t.get('Z')!.diff]).toEqual([3, 3, 3, 2]);
  expect(rankTeams(['X', 'Y', 'Z'], ms, ['score_diff', 'score_scored', 'head_to_head'])).toEqual(['X', 'Z', 'Y']);
});
test('a walkover for side B reads the same', () => {
  const t = computeStats(['X', 'Y'], [wo('B', 4)]);
  expect(t.get('Y')).toMatchObject({ won: 1, points: 3, diff: 4 });
  expect(t.get('X')).toMatchObject({ lost: 1, points: 0, diff: -4 });
});
test('walkoverGoalsOf (server) = 3 unless a whole number ≥ 1 is typed; a blank is never 0', () => {
  for (const [typed, want] of [[3, 3], [5, 5], [10, 10], [undefined, 3], [null, 3], [0, 3], [-1, 3], [2.5, 3]] as Array<[unknown, number]>) {
    expect(walkoverGoalsOf('football', { walkoverGoals: typed } as never)).toBe(want);
  }
  expect(walkoverGoalsOf('hockey', { walkoverGoals: 5 } as never)).toBeNull();
});
