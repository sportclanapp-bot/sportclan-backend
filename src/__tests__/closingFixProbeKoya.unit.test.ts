/**
 * Closing check (18 Dec 2026) · P5 · CC-KOYA: the Koya fix (a cancelled game always counts in the opponent's maximum) with
 * a points template that scores a no-result (pts.noResult set). A cancelled game is never "played" in the table (standings:
 * only completed / abandoned count), so it must count in the maximum whatever the no-result points are.
 */
import { rankTeams, pointsFor, type GMatch } from '../utils/standings';

const pts = { ...pointsFor('chess'), noResult: 0.5 };
const g = (round: number, w: string, b: string, res: 'w' | 'b' | 'd', extra: Partial<GMatch> = {}): GMatch => ({
  round, team_a_id: w, team_b_id: b, winner_team_id: res === 'w' ? w : res === 'b' ? b : null, status: 'completed', score_summary: {}, ...extra,
});
it('P5 · CC-KOYA: with no-result points set, an opponent\'s cancelled game still counts in their maximum', () => {
  const ms = [g(1, 'A', 'C', 'w'), g(2, 'C', 'D', 'w'), { ...g(3, 'C', 'E', 'd'), status: 'cancelled', winner_team_id: null }, g(1, 'B', 'F', 'w'), g(2, 'F', 'G', 'w')];
  expect(rankTeams(['A', 'B', 'C', 'D', 'E', 'F', 'G'], ms, ['koya'], pts).filter((x) => x === 'A' || x === 'B')).toEqual(['B', 'A']);
});
