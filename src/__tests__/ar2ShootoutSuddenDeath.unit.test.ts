/**
 * Team-group audit round 2 (N-b, 16 Dec 2026) · a series game's shoot-out kick by kick (hockey / football): in SUDDEN
 * DEATH a round is decided only once BOTH sides have kicked in it. A scores in round 6 and B has not kicked yet → not
 * decided (B may still level); B misses → A wins 4–3; B scores → level again, on to round 7. The same table runs in the
 * app (`__tests__/ar2ShootoutSuddenDeath.test.ts`: shootoutRules.ts is byte-identical in both repos). It guards a series
 * game's `game_end` (scoring.controller: a level game ends only on a decided shoot-out). The auditor's AR2-B5 (`>=` for
 * `===`) fails here.
 */
import { gameShootout } from '../utils/shootoutRules';

const kick = (side: 'A' | 'B', scored: boolean) => ({ event_type: 'note', payload: { kind: 'shootout_kick', team_side: side, scored } });
// 5 each, level 3–3: A ✓✗✓✗✓, B ✓✓✗✓✗ (alternating, A first)
const five = [kick('A', true), kick('B', true), kick('A', false), kick('B', true), kick('A', true), kick('B', false), kick('A', false), kick('B', true), kick('A', true), kick('B', false)];

test('after 5 each, level 3–3: no winner yet', () => {
  expect(gameShootout(five, 5)).toBeNull();
});
test('sudden death: A scores in round 6 and B has not kicked yet → NOT decided', () => {
  expect(gameShootout([...five, kick('A', true)], 5)).toBeNull();
});
test('sudden death: B misses in reply → decided, A wins 4–3', () => {
  expect(gameShootout([...five, kick('A', true), kick('B', false)], 5)).toEqual({ A: 4, B: 3, winner: 'A' });
});
test('sudden death: B scores in reply → level 4–4, round 7; A misses, B not yet kicked → still not decided; B scores → B wins 5–4', () => {
  const six = [...five, kick('A', true), kick('B', true)];
  expect(gameShootout(six, 5)).toBeNull();
  expect(gameShootout([...six, kick('A', false)], 5)).toBeNull();
  expect(gameShootout([...six, kick('A', false), kick('B', true)], 5)).toEqual({ A: 4, B: 5, winner: 'B' });
});
test('sudden death with B kicking first: B scores in round 6, A not yet → NOT decided', () => {
  const fiveB = five.map((k) => ({ ...k, payload: { ...k.payload, team_side: k.payload.team_side === 'A' ? 'B' : 'A' } }));
  expect(gameShootout([...fiveB, kick('B', true)], 5)).toBeNull();
  expect(gameShootout([...fiveB, kick('B', true), kick('A', false)], 5)).toEqual({ A: 3, B: 4, winner: 'B' });
});
test('3 each (a 3-kick shoot-out): A scores in round 4, B not yet → NOT decided', () => {
  const three = [kick('A', true), kick('B', true), kick('A', false), kick('B', false), kick('A', true), kick('B', true)];
  expect(gameShootout(three, 3)).toBeNull();
  expect(gameShootout([...three, kick('A', true)], 3)).toBeNull();
  expect(gameShootout([...three, kick('A', true), kick('B', false)], 3)).toEqual({ A: 3, B: 2, winner: 'A' });
});
