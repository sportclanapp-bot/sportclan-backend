/**
 * AS-9 A for carrom (Dipak, 12 Dec 2026) · a NEW carrom tournament starts on the straight-win walkover:
 * the games a win needs, each game at the tournament's target to 0 (25–0, 25–0; the junior game 21–0).
 * The organiser can change it (No score); a tournament without the setting (every existing one) is untouched.
 */
import { walkoverPresetFor, walkoverRefusal } from '../utils/tournamentSettings';
import { walkoverScoreFor, withWalkoverScore, awardForfeitScore } from '../utils/walkoverScore';
import { normalizeRules, CARROM_JUNIOR } from '../utils/matchRules';
import { computeStats } from '../utils/standings';

const settings = { v: 1, walkoverScore: 'straight' as const };
const rules = (r: Record<string, unknown>) => normalizeRules('carrom', { v: 1, ...r });

test('the preset: carrom a straight win (accepted); "No score" still allowed; a number refused', () => {
  expect([walkoverPresetFor('carrom'), walkoverPresetFor('Carrom'), walkoverPresetFor('badminton')]).toEqual(['straight', 'straight', null]);
  expect(walkoverRefusal('carrom', 'straight')).toBeNull();
  expect(walkoverRefusal('carrom', null)).toBeNull();
  expect(walkoverRefusal('carrom', 25)?.error).toBe('A walkover here is a straight win or no score.');
});

test('the games written: 25–0, 25–0 in a best of 3 to 25; the junior game 21–0; one game; best of 5', () => {
  const a = withWalkoverScore('carrom', rules({ bestOf: 3, target: 25 }), {}, 'B', settings);
  expect([a.walkover_score, a.B.sets, a.A.sets, a.walkover_sets]).toEqual([{ B: 2, A: 0 }, [25, 25], [0, 0], true]);
  const j = withWalkoverScore('carrom', rules({ ...CARROM_JUNIOR, bestOf: 3 }), {}, 'A', settings);
  expect([j.A.sets, j.B.sets, j.A.score]).toEqual([[21, 21], [0, 0], 2]);
  const one = withWalkoverScore('carrom', rules({ bestOf: 1, target: 29 }), {}, 'A', settings);
  expect([one.A.sets, one.B.sets]).toEqual([[29], [0]]);
  const five = withWalkoverScore('carrom', rules({ bestOf: 5 }), {}, 'A', settings);
  expect([five.A.sets, five.B.sets]).toEqual([[25, 25, 25], [0, 0, 0]]);
});

test('point carrom (no target): the games won only, no game points', () => {
  const p = withWalkoverScore('carrom', rules({ bestOf: 3, carromMode: 'points' }), {}, 'A', settings);
  expect([p.walkover_score, p.A.sets, p.walkover_sets]).toEqual([{ A: 2, B: 0 }, undefined, undefined]);
});

test('existing tournaments untouched: no setting → no score, no games; an award still asks for a score', () => {
  expect(walkoverScoreFor('carrom', rules({ bestOf: 3 }), { v: 1 })).toBeNull();
  expect(walkoverScoreFor('carrom', rules({ bestOf: 3 }), undefined)).toBeNull();
  const d = withWalkoverScore('carrom', rules({ bestOf: 3 }), {}, 'A', { v: 1 });
  expect([d.walkover_score, d.A?.sets]).toEqual([undefined, undefined]);
  expect(awardForfeitScore('carrom', rules({ bestOf: 3 }), { v: 1 })).toBeNull();
  expect(awardForfeitScore('carrom', rules({ bestOf: 3 }), settings)).toBe(2);
});

test('the server’s table counts the walkover’s points (50–0) and games (2–0)', () => {
  const ss: Record<string, any> = { ...withWalkoverScore('carrom', rules({ bestOf: 3 }), {}, 'B', settings), walkover: true };
  const t = computeStats(['A', 'B'], [{ team_a_id: 'A', team_b_id: 'B', winner_team_id: 'B', status: 'completed', score_summary: ss }] as never);
  const a = t.get('A')!; const b = t.get('B')!;
  expect([b.won, b.scored, b.rallyFor, b.rallyAgainst]).toEqual([1, 2, 50, 0]);
  expect([a.lost, a.conceded, a.rallyFor, a.rallyAgainst]).toEqual([1, 2, 0, 50]);
});
