/**
 * E64 FINAL FIXES · L3 FF-N3: what parseOversBalls does with decimal overs, pinned. A value
 * whose ball digit (first decimal, rounded) is 6 or more is decimal overs → the nearest
 * whole ball; anything else is o.b notation. So "37.1666" (37 overs 1 ball written as
 * decimal overs) reads as 37.2 overs = 224 balls, not 223 — the ambiguity parseOversNum
 * always had; today's writers store o.b.
 */
import { parseOversBalls, parseOversNum } from '../utils/standings';

it.each([
  ['4.4', 28], ['16', 96], ['19.5', 119], [' 7.2 ', 44], ['0.1', 1],
  ['37.8333', 227], ['4.6', 28], ['4.75', 29],
  ['37.1666', 224], ['37.25', 225],
])('%j → %i balls', (x, balls) => {
  expect(parseOversBalls(x)).toBe(balls);
});

it('agrees with parseOversNum (× 6) wherever that is a whole ball', () => {
  for (const x of ['4.4', '16', '19.5', '37.1666', '37.8333']) expect(parseOversBalls(x)).toBe(Math.round(parseOversNum(x)! * 6));
});

it('nothing usable → null', () => {
  for (const x of [null, undefined, 'abc', '-1']) expect(parseOversBalls(x)).toBeNull();
});
