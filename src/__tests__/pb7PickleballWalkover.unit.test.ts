/**
 * PB-7 (Dipak, 4 Dec 2026: A — "if the rulebook says otherwise, follow it") · a pickleball walkover on the
 * server. The preset "straight" is accepted; USA Pickleball 2026 Rule 22.K: a forfeited match goes down as
 * every game at its target to 0 (11–0, 11–0), so the server writes those games and the table counts their
 * points. An awarded match with no score takes the same (the official forfeit, as volleyball's FIVB 6.4).
 */
import { walkoverPresetFor, walkoverRefusal } from '../utils/tournamentSettings';
import { awardForfeitScore, withWalkoverScore } from '../utils/walkoverScore';
import { normalizeRules } from '../utils/matchRules';
import { computeStats } from '../utils/standings';

const settings = { v: 1, walkoverScore: 'straight' as const };
const rules = (r: Record<string, unknown>) => normalizeRules('pickleball', { v: 1, ...r });

test('the preset: pickleball a straight win (accepted); badminton none', () => {
  expect([walkoverPresetFor('pickleball'), walkoverPresetFor('badminton')]).toEqual(['straight', null]);
  expect(walkoverRefusal('pickleball', 'straight')).toBeNull();
});

test('the games written: 11–0, 11–0 in a best of 3 to 11; 15–0 in one game to 15; every game when all are played', () => {
  const a = withWalkoverScore('pickleball', rules({ bestOf: 3 }), {}, 'B', settings);
  expect([a.walkover_score, a.B.sets, a.A.sets, a.walkover_sets]).toEqual([{ B: 2, A: 0 }, [11, 11], [0, 0], true]);
  const b = withWalkoverScore('pickleball', rules({ bestOf: 1, target: 15 }), {}, 'A', settings);
  expect([b.A.sets, b.B.sets]).toEqual([[15], [0]]);
  const c = withWalkoverScore('pickleball', rules({ bestOf: 3, allGames: true }), {}, 'A', settings);
  expect([c.A.sets, c.B.sets]).toEqual([[11, 11, 11], [0, 0, 0]]);
  // no setting: no score, no games (as before)
  const d = withWalkoverScore('pickleball', rules({ bestOf: 3 }), {}, 'A', { v: 1 });
  expect([d.walkover_score, d.A?.sets]).toEqual([undefined, undefined]);
});

test('an award with no score typed takes the rulebook’s forfeit; badminton still asks', () => {
  expect(awardForfeitScore('pickleball', rules({ bestOf: 3 }), { v: 1 })).toBe(2);
  expect(awardForfeitScore('badminton', normalizeRules('badminton', { v: 1, bestOf: 3 }), { v: 1 })).toBeNull();
});

test('the server’s table counts the walkover’s points (22–0)', () => {
  const ss: Record<string, any> = { ...withWalkoverScore('pickleball', rules({ bestOf: 3 }), {}, 'B', settings), walkover: true };
  const t = computeStats(['A', 'B'], [{ team_a_id: 'A', team_b_id: 'B', winner_team_id: 'B', status: 'completed', score_summary: ss }] as never);
  const a = t.get('A')!; const b = t.get('B')!;
  expect([b.won, b.rallyFor, b.rallyAgainst]).toEqual([1, 22, 0]);
  expect([a.lost, a.rallyFor, a.rallyAgainst]).toEqual([1, 0, 22]);
});
