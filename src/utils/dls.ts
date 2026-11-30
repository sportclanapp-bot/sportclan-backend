// Simplified Duckworth-Lewis-Stern method.
//
// The full DLS uses a proprietary resource table that ICC licenses. This
// implementation uses the commonly-published approximation formula:
//
//   Resources remaining = 100 × (1 - b^(overs_remaining)) × wickets_factor
//
// where b ≈ 0.04 per over and wickets_factor scales linearly.
// Accurate enough for community cricket; not ICC-certified.

const WICKET_FACTORS = [1.0, 0.95, 0.88, 0.80, 0.70, 0.59, 0.47, 0.35, 0.24, 0.14, 0.05];
// Index = wickets lost (0-10)

/**
 * F143 (launch test plan): the factor for `wicketsLost` of a side that is all out at `allOut`
 * (players − 1, + 1 with last man stands). The table is for 10; a side of another size is read at
 * the same SHARE of its wickets, between the table's rows — 11-a-side reads it exactly as before.
 */
function wicketFactor(wicketsLost: number, allOut = 10): number {
  const w = Math.max(0, Math.min(10, (wicketsLost * 10) / Math.max(1, allOut)));
  const lo = Math.floor(w); const hi = Math.min(10, lo + 1);
  const a = WICKET_FACTORS[lo] ?? 0; const b = WICKET_FACTORS[hi] ?? 0;
  return a + (b - a) * (w - lo);
}

function resourcesRemaining(oversLeft: number, wicketsLost: number, allOut = 10): number {
  const wf = wicketFactor(wicketsLost, allOut);
  const overFraction = 1 - Math.pow(0.96, oversLeft);
  return 100 * overFraction * wf;
}

export interface DLSResult {
  revisedTarget: number;
  resourcesTeam1: number;
  resourcesTeam2: number;
  method: 'DLS';
}

/**
 * Calculate the DLS revised target for the team batting second.
 *
 * @param team1Score      - First innings total (runs scored by Team 1)
 * @param totalOvers      - Total overs allocated per side before interruption
 * @param team2OversLeft  - Overs remaining for Team 2 after the interruption
 * @param team2Wickets    - Wickets lost by Team 2 at the point of interruption
 * @param team2OversFaced - Overs Team 2 had already batted when play stopped
 *                          (0 when the innings was cut before it started)
 *
 * F138 (launch test plan): Team 2 is charged only the resources the
 * interruption took away — R2 = R(full innings) − [R(left at the stoppage, w) −
 * R(left after it, w)] — not just what it has left. Using only what was left
 * set a side on 100/2 after 10 of 20 overs a target of 60 (5 overs lost) and,
 * with no overs lost at all, 107 instead of 201.
 */
export function calculateDLSTarget(
  team1Score: number,
  totalOvers: number,
  team2OversLeft: number,
  team2Wickets: number,
  team2OversFaced = 0,
  /** F143: the wickets that make Team 2 all out (10 for 11-a-side). */
  allOut = 10,
): DLSResult {
  const r1 = resourcesRemaining(totalOvers, 0, allOut); // Team 1 had full resources
  const faced = Math.max(0, Math.min(totalOvers, team2OversFaced));
  const leftAtStoppage = Math.max(team2OversLeft, totalOvers - faced);
  const lost = resourcesRemaining(leftAtStoppage, team2Wickets, allOut) - resourcesRemaining(team2OversLeft, team2Wickets, allOut);
  const r2 = r1 - lost;

  // Guard against zero/negative Team-1 resources (e.g. totalOvers=0) — the
  // ratio would be NaN/Infinity and revisedTarget would come back NaN (A5-013).
  // With no resources to scale against, fall back to "no reduction".
  if (r1 <= 0) {
    return {
      revisedTarget: team1Score + 1,
      resourcesTeam1: 0,
      resourcesTeam2: Math.round(r2 * 100) / 100,
      method: 'DLS',
    };
  }

  // DLS formula: if R2 < R1 → target reduced proportionally
  const ratio = r2 / r1;
  const revisedTarget = Math.ceil(team1Score * ratio) + 1; // +1 because target = score to beat

  return {
    revisedTarget,
    resourcesTeam1: Math.round(r1 * 100) / 100,
    resourcesTeam2: Math.round(r2 * 100) / 100,
    method: 'DLS',
  };
}

/**
 * F-44 · refuse the impossible instead of answering it.
 *
 * `calculateDLSTarget` has a guard for zero Team-1 resources that returns
 * "no reduction" so the caller never sees a NaN. That is correct arithmetic and
 * a terrible answer: with totalOvers = 0 and a Team-1 score of 0 it returns a
 * revised target of 1, which the app printed as "Revised target: 1" beside a
 * Calculate button, with nothing to say it was nonsense. A scorer in the rain
 * could act on it.
 *
 * So the endpoint validates first. The app validates too — it has to, to put the
 * reason on its own button before the request is made — but a client-side check
 * is a courtesy, not a rule, and this is the rule. Same wording on both sides so
 * a scorer never sees the refusal change shape depending on where it came from.
 *
 * Returns the reason, or null when the numbers describe a real match.
 */
export function dlsInputProblem(input: {
  team1Score: number;
  totalOvers: number;
  team2OversLeft: number;
  team2Wickets: number;
  /** F138: overs Team 2 had batted when play stopped (optional; 0 = not started). */
  team2OversFaced?: number;
  /** F143: the wickets that make Team 2 all out (10 for 11-a-side). */
  allOut?: number;
}): string | null {
  const { team1Score, totalOvers, team2OversLeft, team2Wickets } = input;
  const faced = input.team2OversFaced ?? 0;
  if (![team1Score, totalOvers, team2OversLeft, team2Wickets].every((n) => Number.isFinite(n))) {
    return 'Those are not all numbers.';
  }
  if (totalOvers < 1) return 'Total overs must be at least 1 — there is nothing to reduce from.';
  if (team1Score < 0) return "Team 1's score cannot be negative.";
  const allOut = input.allOut != null && Number.isInteger(input.allOut) && input.allOut >= 1 ? input.allOut : 10;
  if (team2Wickets < 0 || team2Wickets > allOut) return `Wickets lost is between 0 and ${allOut}.`;
  if (team2Wickets === allOut) return 'Team 2 is all out — the innings is over, so there is no target to revise.';
  if (team2OversLeft < 0) return 'Overs remaining cannot be negative.';
  if (team2OversLeft > totalOvers) return 'Team 2 cannot have more overs left than the match allows.';
  if (!Number.isFinite(faced) || faced < 0) return 'Overs batted cannot be negative.';
  // E64 decisions D-32 (G1-003, Dipak 30 Nov 2026): 0 overs left is a chase stopped for good — its par score (the
  // target − 1) decides it. Only a chase that never started has nothing to decide. Same words as the app.
  if (team2OversLeft === 0 && !(faced > 0)) return 'No overs remain and Team 2 hasn’t faced a ball — there is no chase to decide. End it as no result, or award it.';
  if (faced > 0 && team2OversLeft > totalOvers - faced + 1e-9) {
    const left = Math.round((totalOvers - faced) * 6) / 6;
    const batted = oversWords(faced);
    return `Team 2 has batted ${batted} ${batted === '1' ? 'over' : 'overs'}, so at most ${oversWords(left)} can be left.`;
  }
  return null;
}

/** 10 → "10", 10.5 → "10.3" (cricket's overs.balls). */
function oversWords(overs: number): string {
  const balls = Math.round(overs * 6);
  const whole = Math.floor(balls / 6); const rem = balls % 6;
  return rem ? `${whole}.${rem}` : String(whole);
}
