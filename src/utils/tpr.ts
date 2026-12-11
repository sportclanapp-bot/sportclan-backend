/**
 * CH-3 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · the tournament performance rating, FIDE's way:
 *   FIDE Tie-Break Regulations C.07 (2024): TPR = ARO + dp, over the games played over the board (byes and forfeits
 *   out); ARO = the opponents' average rating rounded to the nearest whole number (0.5 up).
 *   FIDE Rating Regulations (2024) table 8.1(a): dp from the fractional score p, rounded to 2 decimals; symmetric
 *   about 0.50 (p below it gives −dp of 1 − p); p = 1 → +800, p = 0 → −800.
 * SportClan: a game against an unrated opponent is left out of the average and the score alike; none rated → 0.
 */

/** Table 8.1(a): dp for p = 0.50, 0.51, … 1.00 (index = hundredths above 0.50). */
export const FIDE_DP: readonly number[] = [
  0, 7, 14, 21, 29, 36, 43, 50, 57, 65,
  72, 80, 87, 95, 102, 110, 117, 125, 133, 141,
  149, 158, 166, 175, 184, 193, 202, 211, 220, 230,
  240, 251, 262, 273, 284, 296, 309, 322, 336, 351,
  366, 383, 401, 422, 444, 470, 501, 538, 589, 677,
  800,
];

/** dp for a fractional score p (0–1), p rounded to 2 decimals first. */
export function dpFor(p: number): number {
  const h = Math.round(Math.min(1, Math.max(0, p)) * 100 + 1e-9); // hundredths, 0.5 up
  return h >= 50 ? FIDE_DP[h - 50]! : -FIDE_DP[50 - h]!;
}

/** TPR over the rated games played: each game's opponent rating and the player's score in it (1, ½, 0). */
export function tournamentPerformance(games: ReadonlyArray<{ rating: number; score: number }>): number {
  if (!games.length) return 0;
  const aro = Math.round(games.reduce((s, g) => s + g.rating, 0) / games.length);
  const p = games.reduce((s, g) => s + g.score, 0) / games.length;
  return aro + dpFor(p);
}
