/** FB-203 (football kit, 8 Dec 2026) · the backend side of the shoot-out fixture table (the app's `fb203Shootout.test.ts` runs the same table and checks the two files are byte-identical). */
import { shootoutProblem, validShootout, gameShootout, shootoutKicksOf, shootoutWinner, scoreWithShootout, shootoutApplies } from '../utils/shootoutRules';

test('a tally: whole numbers, never level, sudden death ends by one, the first N stop once one side cannot be caught', () => {
  expect(shootoutProblem(4, 3, 5)).toBeNull();
  expect(shootoutProblem(3, 0, 5)).toBeNull();
  expect(shootoutProblem(4, 1, 5)).toBeNull();
  expect(shootoutProblem(5, 3, 5)).toBeNull();
  expect(shootoutProblem(4, 0, 5)).toMatch(/can’t happen with 5 kicks each/);
  expect(shootoutProblem(5, 2, 5)).toMatch(/can’t happen with 5 kicks each/);
  expect(shootoutProblem(2, 2, 5)).toBe('A shootout can’t end level.');
  expect(shootoutProblem(6, 5, 5)).toBeNull();
  expect(shootoutProblem(7, 5, 5)).toBe('After 5 kicks each it’s sudden death, so it ends by one goal (e.g. 6–5).');
  expect(shootoutProblem(2, 0, 3)).toBeNull();
  expect(shootoutProblem(3, 0, 3)).toMatch(/can’t happen with 3 kicks each/);
  expect(shootoutProblem(-1, 0, 5)).toBe('A shootout score is two whole numbers, 0 or more.');
  expect(shootoutProblem(1.5, 0, 5)).toBe('A shootout score is two whole numbers, 0 or more.');
  expect(validShootout(4, 3, 5)).toBe(true); expect(validShootout(3, 3, 5)).toBe(false);
});
test('kicks each: the organiser’s number, else 5; who wins', () => {
  expect([{ penaltyKicks: 3 }, { penaltyKicks: 5 }, { penaltyKicks: 7 }, {}, null, { shootoutTakers: 4 }].map((r) => shootoutKicksOf(r as never))).toEqual([3, 5, 7, 5, 5, 4]);
  expect([shootoutWinner(4, 3), shootoutWinner(3, 4)]).toEqual(['A', 'B']);
});
test('a game’s shoot-out from the typed tally or the pad’s kicks (decided only)', () => {
  const kick = (s: 'A' | 'B', scored: boolean) => ({ event_type: 'note', payload: { kind: 'shootout_kick', team_side: s, scored } });
  expect(gameShootout([{ event_type: 'note', payload: { kind: 'shootout', A: 4, B: 3 } }])).toEqual({ A: 4, B: 3, winner: 'A' });
  expect(gameShootout([{ event_type: 'note', payload: { kind: 'shootout', A: 3, B: 3 } }])).toBeNull();
  const three0 = [kick('A', true), kick('B', false), kick('A', true), kick('B', false), kick('A', true), kick('B', false)];
  expect(gameShootout(three0, 5)).toEqual({ A: 3, B: 0, winner: 'A' });
  expect(gameShootout(three0.slice(0, 5), 5)).toBeNull(); // B still has kicks
  expect(gameShootout([kick('A', true)], 5)).toBeNull();
  expect(gameShootout([], 5)).toBeNull();
});
test('where it applies, and the words', () => {
  expect(shootoutApplies('football', true)).toBe(true); expect(shootoutApplies('football', false)).toBe(false);
  expect(shootoutApplies('football', false, false)).toBe(true); expect(shootoutApplies('cricket', true)).toBe(false);
  expect(scoreWithShootout('football', 2, 2, { A: 4, B: 3 })).toBe('2–2 (4–3 pens)');
});
