/**
 * TN-6 (Dipak, 4 Dec 2026: A) · a tennis walkover. A new tennis tournament's create form starts with
 * "straight" (the server's mirror of the preset accepts it); the walkover then goes down as the sets a
 * win needs, with no games counted — in the server's table as on the phone.
 */
import { walkoverPresetFor, walkoverRefusal } from '../utils/tournamentSettings';
import { walkoverScoreFor, withWalkoverScore } from '../utils/walkoverScore';
import { normalizeRules } from '../utils/matchRules';
import { computeStats } from '../utils/standings';

const settings = { v: 1, walkoverScore: 'straight' as const };

test('the preset: tennis a straight win (accepted); badminton none (pickleball straight since PB-7)', () => {
  expect([walkoverPresetFor('tennis'), walkoverPresetFor('badminton'), walkoverPresetFor('pickleball')]).toEqual(['straight', null, 'straight']);
  expect(walkoverRefusal('tennis', 'straight')).toBeNull();
  expect(walkoverRefusal('tennis', 6)?.error).toBe('A walkover here is a straight win or no score.');
});

test('the sets a win needs in the match’s length', () => {
  expect(walkoverScoreFor('tennis', normalizeRules('tennis', { v: 1, bestOf: 3 }), settings)).toBe(2);
  expect(walkoverScoreFor('tennis', normalizeRules('tennis', { v: 1, bestOf: 5 }), settings)).toBe(3);
  expect(walkoverScoreFor('tennis', normalizeRules('tennis', { v: 1, bestOf: 1 }), settings)).toBe(1);
  expect(walkoverScoreFor('tennis', normalizeRules('tennis', { v: 1, bestOf: 3 }), { v: 1 })).toBeNull();
});

test('the server’s table: 2–0 in sets for the side that turned up, no games either way (none stopped mid-match either)', () => {
  const stopped = { set_tiebreaks: [], A: { score: 0, sets: [4], games: 2 }, B: { score: 1, sets: [6], games: 1 } };
  const ss: Record<string, any> = { ...withWalkoverScore('tennis', normalizeRules('tennis', { v: 1, bestOf: 3 }), stopped, 'B', settings), walkover: true };
  expect(ss.walkover_score).toEqual({ B: 2, A: 0 });
  const t = computeStats(['A', 'B'], [{ team_a_id: 'A', team_b_id: 'B', winner_team_id: 'B', status: 'completed', score_summary: ss }] as never);
  const a = t.get('A')!; const b = t.get('B')!;
  expect([b.won, b.scored, b.conceded, b.rallyFor, b.rallyAgainst]).toEqual([1, 2, 0, 0, 0]);
  expect([a.lost, a.scored, a.conceded, a.rallyFor, a.rallyAgainst]).toEqual([1, 0, 2, 0, 0]);
});
