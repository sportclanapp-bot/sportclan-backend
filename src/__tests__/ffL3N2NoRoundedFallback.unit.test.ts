/**
 * E64 FINAL FIXES · L3 FF-N2: the exact net run rate comes only from a row's runs and balls
 * (or overs). It used to fall back to the row's 3-decimal `nrr` figure when the row had no
 * balls or overs — ranking a rounded value as if it were exact (and an exponent-form figure
 * such as 1e-7 as no rate at all).
 */
import { nrrExact, compareNrr, bestPlacedAcrossGroups } from '../utils/standings';

const frac = (num: number, den: number) => ({ num: BigInt(num), den: BigInt(den) });

it('a row with only the 3-decimal figure has no exact rate', () => {
  expect(nrrExact({ nrr: 1.5 } as never)).toBeNull();
  expect(nrrExact({ nrr: 1e-7 } as never)).toBeNull();
});

it('a row with runs and balls: the exact rate from them, whatever figure it carries', () => {
  // 35 off 28 balls v 83 off 96 → 7.5 − 5.1875 = 37/16.
  const x = nrrExact({ runsScored: 35, ballsFaced: 28, runsConceded: 83, ballsBowled: 96, nrr: 99 } as never);
  expect(x).not.toBeNull();
  expect(compareNrr(x!, frac(37, 16))).toBe(0);
  // From overs (no balls): the same.
  expect(compareNrr(nrrExact({ runsScored: 35, oversFaced: 28 / 6, runsConceded: 83, oversBowled: 16 })!, frac(37, 16))).toBe(0);
});

it('best next-placed: rows with only a figure are not ordered by it — the next step decides', () => {
  const base = { won: 0, drawn: 0, lost: 1, points: 0, played: 1, noResult: 0, rallyFor: 0, rallyAgainst: 0, rallyDiff: 0 };
  const stats = new Map([
    ['X', { ...base, id: 'X', scored: 100, conceded: 120, diff: -20, nrr: 0.5 }],
    ['Y', { ...base, id: 'Y', scored: 110, conceded: 120, diff: -10, nrr: -0.5 }],
  ]) as never;
  expect(bestPlacedAcrossGroups([['a', 'X'], ['b', 'Y']], 1, 1, stats, ['nrr', 'score_diff'])).toEqual(['Y']);
});
