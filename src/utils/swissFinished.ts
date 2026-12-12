/**
 * Board group follow-up (Dipak, 12 Dec 2026) · SERVER GAP 3 of the app early log: is a Swiss finished — every round
 * paired and every game in them played (completed, or decided without play: abandoned)? A bye has no game. The
 * Pairings desk (GET /swiss) shows it, and the TRF export refuses with NOT_FINISHED by this same rule.
 */
export type SwissGame = { team_a_id?: string | null; team_b_id?: string | null; status?: string | null };

export function swissProgress(sw: { rounds: number; paired?: number | null }, games: ReadonlyArray<SwissGame>): { finished: boolean; games_left: number } {
  const left = games.filter((m) => !!m.team_a_id && !!m.team_b_id && m.status !== 'completed' && m.status !== 'abandoned').length;
  return { finished: (sw.paired ?? 0) >= sw.rounds && left === 0, games_left: left };
}
