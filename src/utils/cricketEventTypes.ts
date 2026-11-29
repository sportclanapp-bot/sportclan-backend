/**
 * Closed lists for cricket scoring events (B06-F6). Server-only: cricketRules
 * is a byte-identical copy of the app's file, so these live beside it.
 */
/** The extras a scorer can record (B06-F6): wide, no-ball, bye, leg bye. */
export const CRICKET_EXTRA_TYPES: ReadonlySet<string> = new Set(['Wd', 'Nb', 'B', 'Lb']);

/**
 * Ways a batter can leave the crease (B06-F6) — the app's sheet plus the rare
 * Laws dismissals and `other`, compared the way isDismissal compares them
 * (case and punctuation ignored: `run_out` = `runout`).
 */
const WICKET_TYPES = new Set([
  'bowled', 'caught', 'lbw', 'runout', 'stumped', 'hitwicket', 'hitroof', 'onetiponehand', 'sixandout', 'retiredhurt', 'retiredout', 'retirednotout',
  'obstructingthefield', 'handledtheball', 'hittheballtwice', 'timedout', 'other',
]);
export function isKnownWicketType(wicketType: unknown): boolean {
  return typeof wicketType === 'string' && WICKET_TYPES.has(wicketType.toLowerCase().replace(/[^a-z]/g, ''));
}

/**
 * NEW-1 (E64 batch, 29 Nov 2026): the gully rules' own dismissals are ways out only when the match
 * plays that rule. The server took a 'one tip, one hand' or 'six and out' wicket from any phone
 * (an older app, a stale pad, a script) even with the rule off, and the scorecard then carried a
 * dismissal the match didn't allow. Null when the wicket fits the rules; else the 400 body.
 */
export function ruleOffWicketRefusal(
  wicketType: unknown,
  rules: { oneTipOneHand?: boolean | null; sixAndOut?: boolean | null },
): { error: string; code: string } | null {
  const k = typeof wicketType === 'string' ? wicketType.toLowerCase().replace(/[^a-z]/g, '') : '';
  if (k === 'onetiponehand' && rules.oneTipOneHand !== true) {
    return { error: 'This match isn’t played with one tip, one hand — it isn’t a way out here.', code: 'ONE_TIP_OFF' };
  }
  if (k === 'sixandout' && rules.sixAndOut !== true) {
    return { error: 'This match isn’t played with six and out — it isn’t a way out here.', code: 'SIX_AND_OUT_OFF' };
  }
  return null;
}
