/**
 * P2C-28 (Dipak, 2 Dec 2026: A, as ICC): an abandoned match counts in every stat once a ball was bowled — a ball faced,
 * or one bowled (a wide's runs go on the bowler); before a ball, nowhere.
 */
import { ballBowled } from '../utils/tournamentLeaders';

const line = (o: Record<string, number> = {}) => ({ side: 'A', name: 'P', runs: 0, balls: 0, sixes: 0, bowl_balls: 0, bowl_runs: 0, bowl_wickets: 0, ...o });

describe('P2C-28 · ballBowled', () => {
  it('no players, or only empty lines → no ball bowled', () => {
    expect(ballBowled(null)).toBe(false);
    expect(ballBowled({})).toBe(false);
    expect(ballBowled({ u1: line(), u2: line() } as never)).toBe(false);
  });
  it('a ball faced, a legal ball bowled, or a wide → a ball bowled', () => {
    expect(ballBowled({ u1: line({ balls: 1 }) } as never)).toBe(true);
    expect(ballBowled({ u1: line({ bowl_balls: 1 }) } as never)).toBe(true);
    expect(ballBowled({ u1: line(), u2: line({ bowl_runs: 1 }) } as never)).toBe(true);
  });
});
