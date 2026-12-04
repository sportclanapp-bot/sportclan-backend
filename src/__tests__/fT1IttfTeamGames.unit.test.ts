/**
 * F-T-1 (table tennis Phase 2, 4 Dec 2026) · ITTF Regulations 3.7.5.4: level on match points, the tied are ranked on the
 * matches between them — match points, then the ratio of individual matches (rubbers) won to lost in a team event, then
 * games, then points. The ITTF preset had no games step, so a team event went rubbers → points.
 */
import { rankTeams } from '../utils/standings';
import { tiebreakPresetsFor, tiebreaksFor, tiebreakLabel, tiebreakToken } from '../utils/tournamentSettings';

// Three teams P, Q, R in a round robin of Corbillon ties (first to 3 rubbers, each rubber best of 3 to 11). Each wins one
// tie 3–2 and loses one 2–3: level on match points and on rubbers (5–5). R's wins are 11–9 and its losses 0–11; a P–Q game
// is 11–5. Games won ÷ lost: R 13/10, P 12/10, Q 10/15 → R, P, Q. Points won ÷ lost: P 206/150, Q 213/185, R 143/227 → P, Q, R.
type K = 'P' | 'Q' | 'R';
const gameScore = (w: K, l: K): [number, number] => (w === 'R' ? [11, 9] : l === 'R' ? [11, 0] : [11, 5]);
const PLAN: Array<[K, K, '20' | '21', '20' | '21']> = [['P', 'Q', '20', '21'], ['Q', 'R', '21', '20'], ['R', 'P', '20', '20']]; // [winner, loser, winner's rubbers, loser's rubbers]
function tie(W: K, L: K, wShape: '20' | '21', lShape: '20' | '21') {
  const a: number[] = []; const b: number[] = []; let ra = 0; let rb = 0;
  for (const rw of [L, L, W, W, W] as K[]) {
    const rl: K = rw === W ? L : W;
    const games: K[] = (rw === W ? wShape : lShape) === '20' ? [rw, rw] : [rw, rl, rw];
    for (const gw of games) { const [x, y] = gameScore(gw, gw === W ? L : W); if (gw === W) { a.push(x); b.push(y); } else { a.push(y); b.push(x); } }
    if (rw === W) ra++; else rb++;
  }
  return { team_a_id: W, team_b_id: L, winner_team_id: W, status: 'completed', score_summary: { A: { score: ra, sets: a }, B: { score: rb, sets: b }, tie: { rubbers: 5 } } };
}
const ties = PLAN.map(([w, l, ws, ls]) => tie(w, l, ws, ls));
const ITTF_POINTS = { win: 2, draw: 1.5, loss: 1, noResult: null, walkoverWin: null, walkoverLoss: 0 };

test('F-T-1: a table tennis team event’s ITTF preset is matches, rubbers, games, points between the tied', () => {
  expect(tiebreakPresetsFor('table-tennis', true).find((p) => p.key === 'ittf')).toEqual({ key: 'ittf', label: 'ITTF (among the tied: matches, rubbers, games, points)', order: ['head_to_head', 'h2h_score_ratio', 'h2h_games_ratio', 'h2h_points_ratio'] });
  // singles and doubles: their score is games already — unchanged
  expect(tiebreakPresetsFor('table-tennis').find((p) => p.key === 'ittf')).toEqual({ key: 'ittf', label: 'ITTF (among the tied: matches, games, points)', order: ['head_to_head', 'h2h_score_ratio', 'h2h_points_ratio'] });
});

test('F-T-1: the games ratio between them is a table tennis / badminton step, read and named', () => {
  expect(tiebreaksFor('table-tennis')).toContain('h2h_games_ratio');
  expect(tiebreaksFor('badminton')).toContain('h2h_games_ratio');
  expect(tiebreaksFor('football')).not.toContain('h2h_games_ratio');
  expect(tiebreakToken('h2h_games_ratio')).toBe('h2h_games_ratio');
  expect(tiebreakLabel('table-tennis', 'h2h_games_ratio' as never, true)).toBe('Games ratio between them');
});

test('F-T-1: level on match points and rubbers → games ratio between them decides (ITTF 3.7.5.4), before points', () => {
  const team = tiebreakPresetsFor('table-tennis', true).find((p) => p.key === 'ittf')!.order;
  expect(rankTeams(['P', 'Q', 'R'], ties as never, team as never, ITTF_POINTS as never)).toEqual(['R', 'P', 'Q']);
  // the singles preset on the same ties skips games: points ratio puts R last
  expect(rankTeams(['P', 'Q', 'R'], ties as never, ['head_to_head', 'h2h_score_ratio', 'h2h_points_ratio'], ITTF_POINTS as never)).toEqual(['P', 'Q', 'R']);
});
