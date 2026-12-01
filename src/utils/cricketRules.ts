/**
 * Cricket match rules that depend on how the match was set up — ONE rule for
 * the app and the server (decision A6).
 *
 * This file is byte-identical in both repos:
 *   app     src/scoring/cricketRules.ts
 *   server  src/utils/cricketRules.ts
 * and both repos run the same fixture table against it (cricketRules test).
 * Edit both, or neither.
 *
 *   overs     every format takes an overs choice (it used to be Limited only,
 *             so Box and Pair were scored as 20 overs). A match without one —
 *             created before this — plays 20.
 *   all out   one wicket fewer than the players in that side's line-up (a
 *             last batter can't bat alone), at most 10. A side with no line-up
 *             (typed-in teams) is all out at 10, as before.
 */
import { ordinal, plural } from './plural';

export type CricketFormat = 'limited' | 'box' | 'pair';

export const DEFAULT_OVERS = 20;
export const DEFAULT_ALL_OUT = 10;

/** The overs each format offers on the create form, and its default. */
export const CRICKET_OVERS: Record<CricketFormat, { options: number[]; standard: number }> = {
  limited: { options: [5, 10, 20, 50], standard: 20 },
  box: { options: [4, 6, 8, 10], standard: 6 },
  pair: { options: [4, 6, 8, 10], standard: 8 },
};

export const CRICKET_FORMAT_LABELS: Record<CricketFormat, string> = {
  limited: 'Limited overs',
  box: 'Box cricket',
  pair: 'Pair (overs match)',
};

/** The overs an innings lasts. */
export function inningsOvers(overs: number | null | undefined): number {
  const n = Math.floor(Number(overs));
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_OVERS;
}

/**
 * E64 decisions D-31 (G1-002, Dipak 30 Nov 2026): the overs the CHASE lasts. Once a DLS target is applied the
 * chase is cut to the overs the calculator was given (what it had faced + what rain left), stored as
 * score_summary.dls_overs; before that, or without one stored, the match's overs. Never more than the match's.
 */
export function chaseOvers(overs: number | null | undefined, summary: { dls_applied?: unknown; dls_overs?: unknown } | null | undefined): number {
  const full = inningsOvers(overs);
  const d = Number(summary?.dls_overs);
  return summary?.dls_applied === true && Number.isFinite(d) && d > 0 ? Math.min(full, Math.round(d * 6) / 6) : full;
}

/** The chase's legal balls (D-31): chaseOvers in balls, a whole number. */
export function chaseBalls(overs: number | null | undefined, summary: { dls_applied?: unknown; dls_overs?: unknown } | null | undefined): number {
  return Math.round(chaseOvers(overs, summary) * 6);
}

/** Wickets that end an innings for a side with `players` in its line-up. */
export function allOutWickets(players: number | null | undefined): number {
  const n = Math.floor(Number(players));
  if (!Number.isFinite(n) || n < 2) return DEFAULT_ALL_OUT;
  return Math.min(n - 1, DEFAULT_ALL_OUT);
}

/** BUILD 3.2: players a side a match can set (above 11: everyone in the squad bats). */
export const PLAYERS_MIN = 2;
export const PLAYERS_MAX = Number.MAX_SAFE_INTEGER; // Stage 13 · CR3 (Dipak): no top

/**
 * Per-side all-out. BUILD 3.2: a match that sets its players a side is all out
 * one wicket short of that number (15 a side → 14); otherwise the line-up
 * decides, as before (rows carrying a team_side; at most 10).
 */
export function allOutBySide(
  lineup: Array<{ team_side?: string | null }> | null | undefined,
  playersPerSide?: number | null,
  lastManStands = false,
): { A: number; B: number } {
  // BUILD 3.3: last man stands — the last batter bats on alone, so a side is
  // all out one wicket later.
  const extra = lastManStands ? 1 : 0;
  const n = Number(playersPerSide);
  if (playersPerSide != null && Number.isInteger(n) && n >= PLAYERS_MIN) return { A: n - 1 + extra, B: n - 1 + extra };
  const count = (s: 'A' | 'B') => (lineup ?? []).filter((p) => p.team_side === s).length;
  return { A: allOutWickets(count('A')) + extra, B: allOutWickets(count('B')) + extra };
}

/**
 * SIDE-C3b-1 (N-R7-S145): the line-up a side really used. Players added to the
 * line-up mid-match may not be in the stored rows yet; a side that sent more
 * batters in than its rows say has at least that many players, so its all-out
 * count (and the wickets it can lose) never falls below what was recorded.
 */
export function lineupFromPlay(
  lineup: Array<{ team_side?: string | null }> | null | undefined,
  events: ReadonlyArray<{ event_type: string; payload?: unknown }>,
): Array<{ team_side?: string | null }> {
  const rows: Array<{ team_side?: string | null }> = [...(lineup ?? [])];
  for (const s of ['A', 'B'] as const) {
    const ids = new Set<string>();
    for (const e of events) {
      if (e.event_type !== 'ball' && e.event_type !== 'extra' && e.event_type !== 'wicket') continue;
      const p = (e.payload ?? {}) as Record<string, unknown>;
      if ((p.team_side === 'B' ? 'B' : 'A') !== s) continue;
      for (const k of ['batsman_id', 'non_striker_id']) if (p[k]) ids.add(String(p[k]));
    }
    for (let have = rows.filter((r) => r.team_side === s).length; have < ids.size; have++) rows.push({ team_side: s });
  }
  return rows;
}

/** The cricket format of a match from its stored `format` ("T20", "box", "pair"). */
export function cricketFormatOf(format: string | null | undefined): CricketFormat {
  const f = String(format ?? '').trim().toLowerCase();
  if (f === 'box') return 'box';
  if (f === 'pair') return 'pair';
  return 'limited';
}

/** BUILD 3.1: overs are any whole number in this range; the options above are shortcuts. */
export const OVERS_MIN = 1;
export const OVERS_MAX = Number.MAX_SAFE_INTEGER; // Stage 13 · CR3 (Dipak): no top

/**
 * Can a match be played to `overs`? BUILD 3.1: any whole number from 1 in every
 * format, no top since Stage 13 · CR3 (it was the format's chips only, so a
 * 12-over league game couldn't be set up). The name is kept: it's what create
 * and edit ask.
 */
export function isOfferedOvers(_format: CricketFormat, overs: number | null | undefined): boolean {
  if (overs == null) return true;
  const n = Number(overs);
  return Number.isInteger(n) && n >= OVERS_MIN && n <= OVERS_MAX;
}

/**
 * F-15 · a chase decided by a DLS revised target (the target the chasing side
 * needs to WIN, as the DLS calculator returns it). It was stored and never
 * read, so a rain-shortened chase was still judged on the full first innings.
 *   runs ≥ target        → the chasing side wins (by the wickets in hand)
 *   runs = target − 1    → a tie
 *   fewer                → the side that batted first wins, by
 *                          target − 1 − runs ("won by N runs (DLS)")
 * Null when there is no usable target.
 */
export function dlsOutcome(
  chasingRuns: number,
  dlsTarget: number | null | undefined,
): { winner: 'chaser' | 'defender' | null; runs: number } | null {
  const t = Math.floor(Number(dlsTarget));
  if (!Number.isFinite(t) || t <= 0) return null;
  const r = Math.max(0, Math.floor(Number(chasingRuns) || 0));
  if (r >= t) return { winner: 'chaser', runs: 0 };
  if (r === t - 1) return { winner: null, runs: 0 };
  return { winner: 'defender', runs: t - 1 - r };
}

/**
 * Decisions 2026-09-26 (MATCH_CREATE_TEST_5) · ending a match that is not over.
 *
 * End pressed with the chase unfinished used to award it to the side with more
 * runs, "won by 16 runs" with 23 balls and every wicket left. Now the scorer
 * must choose, and the server refuses an End that doesn't say:
 *   chase under way   award it to the defending side, decide it by DLS, or no result
 *   first innings     award it to either side (a concession), or no result
 * "No result" is an abandonment (it counts for nobody); the other two complete
 * the match. A match whose chase is over needs no choice.
 */
export type UnfinishedEnd = 'award' | 'dls' | 'no_result';
export type CricketStage = 'first_innings' | 'chase' | 'over';

export interface InningsFacts {
  runs: number;
  wickets: number;
  balls: number;
  declared?: boolean;
}

/** Is an innings finished — out of overs, all out, or declared? */
export function inningsFinished(inn: InningsFacts, overs: number | null | undefined, allOut: number): boolean {
  return inn.declared === true || inn.balls >= inningsOvers(overs) * 6 || inn.wickets >= allOut;
}

/** Where a match stands. The chase target is the DLS one when set. */
export function cricketStage(args: {
  first: InningsFacts;
  chase: InningsFacts;
  overs: number | null | undefined;
  firstAllOut: number;
  chaseAllOut: number;
  dlsTarget?: number | null;
  /** D-31: the chase's balls when a DLS target cut it (chaseBalls); else the match's overs. */
  chaseBalls?: number | null;
}): CricketStage {
  if (!inningsFinished(args.first, args.overs, args.firstAllOut)) return 'first_innings';
  const dls = Math.floor(Number(args.dlsTarget));
  const target = Number.isFinite(dls) && dls > 0 ? dls : args.first.runs + 1;
  const cut = Number(args.chaseBalls);
  const over = args.chase.runs >= target
    || args.chase.wickets >= args.chaseAllOut
    || args.chase.balls >= (Number.isFinite(cut) && cut > 0 ? cut : inningsOvers(args.overs) * 6);
  return over ? 'over' : 'chase';
}

/** The ends a scorer may pick at this stage; none once the match is over. */
export function unfinishedEnds(stage: CricketStage): UnfinishedEnd[] {
  if (stage === 'chase') return ['award', 'dls', 'no_result'];
  if (stage === 'first_innings') return ['award', 'no_result'];
  return [];
}

/** May this side be awarded the match? In a chase, only the defending side. */
export function awardAllowed(stage: CricketStage, winner: 'A' | 'B' | null | undefined, defendingSide: 'A' | 'B'): boolean {
  if (winner !== 'A' && winner !== 'B') return false;
  if (stage === 'chase') return winner === defendingSide;
  return stage === 'first_innings';
}

/**
 * Retired hurt is not a dismissal (2026-09-26, after MATCH_CREATE_TEST_5). The
 * batter leaves, a new batter comes in, and the retired batter may come back
 * later in the innings; on the scorecard they are "retired hurt", not out. It
 * does not count toward all out, the bowler's wickets, or "won by N wickets".
 * Retired OUT is a dismissal (a wicket, credited to no bowler).
 * Every other wicket kind — and an old wicket with no kind — is a dismissal.
 */
export function isDismissal(wicketType: unknown): boolean {
  const k = String(wicketType ?? '').toLowerCase().replace(/[^a-z]/g, '');
  // BUILD 3.4: retired not out (the retire-at-N rule) is not a dismissal either.
  return k !== 'retiredhurt' && k !== 'retirednotout';
}

/**
 * F141 (launch test plan) · the batter a wicket puts out. A run-out (and, E64 final 39, obstructing the field)
 * can be of the batter at the bowler's end (`out_batsman_id`); every other wicket — and every older one — is the
 * batter who faced (`batsman_id`).
 */
export function outBatterOf(p: { batsman_id?: unknown; batsman_name?: unknown; out_batsman_id?: unknown; out_batsman_name?: unknown } | null | undefined): { id: string | null; name: string | null } {
  if (typeof p?.out_batsman_id === 'string' && p.out_batsman_id) return { id: p.out_batsman_id, name: typeof p.out_batsman_name === 'string' ? p.out_batsman_name : null };
  return { id: typeof p?.batsman_id === 'string' ? p.batsman_id : null, name: typeof p?.batsman_name === 'string' ? p.batsman_name : null };
}

/**
 * F141 · a wicket off a wide or a no-ball (Laws 21, 22) — and (E64 gaps G-05) a run-out while running byes /
 * leg-byes: the extra is its own event (a wide / no-ball's penalty and runs; a bye's runs, a ball of the over), then
 * the wicket, `is_extra` (no further ball), says `off`.
 * Off a wide a batter can be stumped, run out, out hit wicket or obstructing the field; off a no-ball
 * run out, obstructing the field or hit the ball twice (P2-001, Laws 21.18 / 22.7; handled the ball is
 * part of obstructing since 2017). Only a run-out or (E64 final 39) obstructing the field — and (L3 FF-N5) handled the
 * ball — can be of the non-striker.
 * Null when the wicket is possible.
 */
export type WicketOff = 'wide' | 'no_ball' | 'bye' | 'leg_bye';
export const WICKET_OFF: Readonly<Record<WicketOff, readonly string[]>> = {
  wide: ['stumped', 'runout', 'hitwicket', 'obstructingthefield', 'handledtheball'],
  no_ball: ['runout', 'obstructingthefield', 'handledtheball', 'hittheballtwice'],
  // E64 gaps G-05 (Dipak approved, 30 Nov 2026): run out while the batters run byes / leg-byes — the bye is the
  // delivery (its runs are extras), the run-out follows it as no further ball.
  // E64 decisions D-28 (G4-003, Dipak 30 Nov 2026): obstructing the field while running them too (the Laws allow it) —
  // the runs completed count as byes / leg-byes; not the bowler's wicket.
  bye: ['runout', 'obstructingthefield'],
  leg_bye: ['runout', 'obstructingthefield'],
};
/**
 * E64 · NEW-2 (Dipak, 29 Nov 2026: the Laws of Cricket): the ways out that are NOT the bowler's wicket — run out,
 * the retirements, obstructing the field, handled the ball, hit the ball twice, timed out and "other". They are
 * still a team wicket and the batter is out. Everything else (bowled, caught, lbw, stumped, hit wicket and the
 * gully outs) is the bowler's; so is an empty / unknown kind (old logs sent none — kept as it always was).
 */
const NOT_THE_BOWLERS = new Set(['runout', 'retired', 'retiredhurt', 'retiredout', 'retirednotout', 'obstructingthefield', 'obstructing', 'handledtheball', 'hittheballtwice', 'timedout', 'other']);
export function bowlerCredited(wicketType: unknown): boolean {
  return !NOT_THE_BOWLERS.has(String(wicketType ?? '').toLowerCase().replace(/[^a-z]/g, ''));
}
/** P2-001: the balls besides a fair one this dismissal can come off (empty: a fair ball only). */
export function offBallsFor(kind: unknown): WicketOff[] {
  const k = String(kind ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return (['wide', 'no_ball', 'bye', 'leg_bye'] as const).filter((o) => WICKET_OFF[o].includes(k));
}
const OFF_BALL_WORDS: Record<string, string> = { runout: 'Run out', stumped: 'Stumped', hitwicket: 'Hit wicket', obstructingthefield: 'Obstructing the field', handledtheball: 'Handled the ball', hittheballtwice: 'Hit the ball twice' };
/** The question the pad asks after the kind: "Run out off which ball?". */
export function offBallTitle(kind: unknown): string {
  const k = String(kind ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return `${OFF_BALL_WORDS[k] ?? 'Out'} off which ball?`;
}
/**
 * E64 final 39 (Dipak, 1 Dec 2026): the pad asks "which batter?" for a run-out (off any ball) and for obstructing the
 * field; every other wicket is the striker's. E64 final fixes 52 (Dipak, 1 Dec 2026): obstructing off ANY ball — a
 * fair ball, a wide, a no-ball (a free hit too), byes / leg-byes — not only while running byes / leg-byes.
 * L3 FF-N5: handled the ball too (part of obstructing the field since 2017 — either batter can do it).
 * L3 FF-N6: which ball it came off no longer matters, so it isn't a parameter.
 */
export function asksWhichBatter(kind: unknown): boolean {
  const k = String(kind ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return k === 'runout' || k === 'obstructingthefield' || k === 'handledtheball';
}
export function wicketShapeProblem(p: { wicket_type?: unknown; off?: unknown; batsman_id?: unknown; non_striker_id?: unknown; out_batsman_id?: unknown; is_extra?: unknown } | null | undefined): string | null {
  const k = String(p?.wicket_type ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (p?.off != null) {
    if (p.off !== 'wide' && p.off !== 'no_ball' && p.off !== 'bye' && p.off !== 'leg_bye') return 'A wicket can be off a wide, a no-ball, byes or leg-byes — nothing else.';
    if (!WICKET_OFF[p.off].includes(k)) return p.off === 'wide' ? 'Off a wide a batter can only be stumped, run out, out hit wicket or obstructing the field.' : p.off === 'no_ball' ? 'Off a no-ball a batter can only be run out, out obstructing the field or hit the ball twice.' : 'Off byes or leg-byes a batter can only be run out or out obstructing the field.';
    if (p.is_extra !== true) return 'A wicket off a wide, a no-ball, byes or leg-byes is no ball of the over.';
  }
  if (p?.out_batsman_id != null) {
    // E64 final 39 (Dipak, 1 Dec 2026): obstructing the field can be of either batter too (the pad asks it off any
    // ball since final fixes 52); an older app sends no out_batsman_id and the striker is out, as before.
    // L3 FF-N5: handled the ball (part of obstructing since 2017) as obstructing — new apps only, both batters named.
    const obstructing = k === 'obstructingthefield';
    const handled = k === 'handledtheball';
    if (k !== 'runout' && !obstructing && !handled) return 'Only a run-out, obstructing the field or handled the ball can be of the batter at the other end.';
    if (typeof p.out_batsman_id !== 'string' || !p.out_batsman_id || p.out_batsman_id === p.batsman_id) return obstructing ? 'Name the batter at the other end who was out obstructing the field.' : handled ? 'Name the batter at the other end who handled the ball.' : 'Name the batter at the other end who was run out.';
    // L3 FB-N2: the batter named is the one at the other end. Obstructing (new with decision 39, whose apps send both
    // batters on every ball) must name both; a run-out is checked whenever the ball names the non-striker (apps from
    // F141 to N-R7-269 sent a run-out's out_batsman_id with no non_striker_id, and are still taken).
    const nonStriker = typeof p.non_striker_id === 'string' && p.non_striker_id ? p.non_striker_id : null;
    if ((obstructing || handled) && (!nonStriker || typeof p.batsman_id !== 'string' || !p.batsman_id)) return obstructing ? 'Name both batters for obstructing the field by the batter at the other end.' : 'Name both batters for handled the ball by the batter at the other end.';
    if (nonStriker && p.out_batsman_id !== nonStriker) return obstructing ? 'The batter out obstructing the field is the striker or the non-striker.' : handled ? 'The batter out handled the ball is the striker or the non-striker.' : 'The batter run out is the striker or the non-striker.';
  }
  return null;
}

/**
 * Audit #48 (11 Oct 2026): runs completed before a run-out count — to the
 * total, the batter and the bowler, like runs off the bat. Only a run-out
 * carries them (`payload.runs`, a whole number, 0 or more); any other
 * wicket's runs are 0.
 * E64 final fixes L3 FF-S1 (Dipak, 1 Dec 2026: correct runs): obstructing the field off a fair ball carries them too
 * (off a wide / no-ball they ride on the extra, off byes / leg-byes on the bye). Older apps sent none: unchanged.
 */
export function wicketRuns(p: { wicket_type?: unknown; type?: unknown; runs?: unknown } | null | undefined): number {
  const k = String(p?.wicket_type ?? p?.type ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (k !== 'runout' && k !== 'obstructingthefield') return 0;
  const n = Number(p?.runs ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** BUILD 3.4: a retire-at-N match's range (off = null). */
export const RETIRE_MIN = 1; // Stage 13 · CR3: any number of runs, 1 or more
export const RETIRE_MAX = Number.MAX_SAFE_INTEGER;

/** BUILD 3.5: the limit the form suggests for max overs per bowler — ⌈overs / 5⌉. */
export function suggestedBowlerOvers(overs: number): number {
  return Math.max(1, Math.ceil(overs / 5));
}

/** BUILD 3.5: a bowler who has bowled their quota (legal balls) can't bowl again this innings. */
export function bowlerQuotaDone(bowlBalls: number | null | undefined, bowlerOvers: number | null | undefined): boolean {
  return !!bowlerOvers && (bowlBalls ?? 0) >= bowlerOvers * 6;
}

/** BUILD 3.6: a wide / no-ball's penalty runs — 0 to 2 (1 is the Laws' and the standard). */
export const EXTRA_RUNS_MIN = 0;
export const EXTRA_RUNS_MAX = Number.MAX_SAFE_INTEGER; // Stage 13 · CR3: the organiser's own value

/**
 * BUILD 3.6: the penalty a wide / no-ball carried. The app stores it on the
 * event (`penalty`), so the event reads the same whatever the match's rules
 * say later; an event from before this carried 1.
 */
export function extraPenaltyOf(payload: unknown): number {
  const n = (payload as { penalty?: unknown } | null | undefined)?.penalty;
  // Stage 13 · CR3: any whole number of runs (no top); anything else is the Laws' 1.
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 1;
}

/**
 * A ball of the over — one the over counts. A ball or a wicket unless marked
 * `is_extra`; a bye or leg-bye; a wide or no-ball only when it is not
 * re-bowled (BUILD 3.7: the event says `rebowl: false`).
 */
export function isBallOfOver(eventType: unknown, payload: unknown): boolean {
  const p = (payload ?? {}) as { is_extra?: unknown; type?: unknown; rebowl?: unknown };
  if (eventType === 'extra') return p.type === 'B' || p.type === 'Lb' || ((p.type === 'Wd' || p.type === 'Nb') && p.rebowl === false);
  if (eventType === 'ball' || eventType === 'wicket') return !p.is_extra;
  return false;
}

/**
 * BUILD 3.8 · free hit: is the next delivery of `side`'s innings a free hit?
 * A no-ball makes it one; a wide bowled again carries it on; any other ball of
 * the over (the free hit itself) uses it up. `events` in the order bowled.
 */
export function freeHitNext(events: ReadonlyArray<{ event_type: string; payload?: unknown }>, side: 'A' | 'B'): boolean {
  let free = false;
  for (const ev of events) {
    const p = (ev.payload ?? {}) as { team_side?: unknown; type?: unknown };
    if ((p.team_side === 'B' ? 'B' : 'A') !== side) continue;
    if (ev.event_type === 'extra' && p.type === 'Nb') free = true;
    else if (isBallOfOver(ev.event_type, ev.payload)) free = false;
  }
  return free;
}

/** BUILD 3.8: a wicket a free hit allows — out only as off a no-ball; a retirement is no delivery, so always. */
const FREE_HIT_OUTS = new Set(['runout', 'obstructingthefield', 'hittheballtwice', 'handledtheball']);
export function allowedOnFreeHit(wicketType: unknown): boolean {
  const k = String(wicketType ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return FREE_HIT_OUTS.has(k) || !isDismissal(k) || k === 'retiredout';
}

/**
 * BUILD 3.9 · super over: a knockout match that ends level is decided by one
 * (a bracket can't advance on a tie). It is recorded as its score — each side's
 * runs, whole numbers that differ; a super over that ties is played again, and
 * the one that decided it is what's entered.
 */
export const SUPER_OVER_MAX = Number.MAX_SAFE_INTEGER; // Stage 13 · CR3: no top
export function validSuperOver(a: unknown, b: unknown): boolean {
  const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= SUPER_OVER_MAX;
  return ok(a) && ok(b) && a !== b;
}
export function superOverWinner(a: number, b: number): 'A' | 'B' {
  return a > b ? 'A' : 'B';
}
/** "Lions won the super over (14–9)". */
export function superOverResultText(winnerName: string, so: { A: number; B: number }): string {
  return `${winnerName} won the super over (${Math.max(so.A, so.B)}–${Math.min(so.A, so.B)})`;
}

/** BUILD 3.10: an innings time cap's range in minutes (off = null). Display and warning only. */
export const INNINGS_MINUTES_MIN = 1; // Stage 13 · CR3: any time, 1 minute or more
export const INNINGS_MINUTES_MAX = Number.MAX_SAFE_INTEGER;

/** Why the innings clock was stopped (item 46, 25 Nov 2026). */
export const INNINGS_PAUSE_REASONS = ['Rain', 'Bad light', 'Drinks', 'Injury', 'Other break'] as const;
type ClockEvent = { event_type: string; payload?: unknown; created_at?: string | null };
/** A stop / restart of the innings clock: a note { kind: 'clock_pause', reason } / { kind: 'clock_resume' }. */
export function isInningsPauseNote(e: { event_type?: string; payload?: unknown }): boolean {
  const kind = (e.payload as { kind?: unknown } | null | undefined)?.kind;
  return (e.event_type === undefined || e.event_type === 'note') && (kind === 'clock_pause' || kind === 'clock_resume');
}
/** When an event was recorded: an action sent late (the offline queue) keeps its tap time as payload.recorded_at. */
function recordedAtMs(e: ClockEvent): number {
  const rec = (e.payload as { recorded_at?: unknown } | null | undefined)?.recorded_at;
  const t = typeof rec === 'string' ? Date.parse(rec) : NaN;
  return Number.isFinite(t) ? t : e.created_at ? Date.parse(e.created_at) : NaN;
}

/**
 * BUILD 3.10 · how long `side`'s innings has run: from its first delivery to
 * `now`. Null before it starts. `warn` from 5 minutes before the cap, `over`
 * once it's reached — the pad says so; nothing is enforced.
 * Item 46 (25 Nov 2026): less the time it was stopped for rain or a break (a delivery bowled while
 * stopped restarts it: the scorer forgot to), from each ball's own time, however late it was sent.
 * `nowMs` is on the server's clock, as the events are.
 */
export function inningsClock(
  events: ReadonlyArray<ClockEvent>,
  side: 'A' | 'B',
  capMinutes: number | null | undefined,
  nowMs: number,
): { elapsed: number; cap: number; warn: boolean; over: boolean; paused: boolean; reason: string | null } | null {
  if (!capMinutes) return null;
  const isDelivery = (ev: ClockEvent) => ev.event_type === 'ball' || ev.event_type === 'extra' || ev.event_type === 'wicket';
  const from = events.findIndex((ev) => isDelivery(ev) && ((ev.payload as { team_side?: unknown } | undefined)?.team_side === 'B' ? 'B' : 'A') === side);
  const start = from < 0 ? NaN : recordedAtMs(events[from]!);
  if (!Number.isFinite(start)) return null;
  let stoppedMs = 0;
  let since: number | null = null;
  let reason: string | null = null;
  for (const ev of events.slice(from + 1)) {
    const kind = isInningsPauseNote(ev) ? (ev.payload as { kind?: unknown }).kind : null;
    const stop = kind === 'clock_pause';
    if (!stop && kind !== 'clock_resume' && !isDelivery(ev)) continue;
    const at = recordedAtMs(ev);
    if (!Number.isFinite(at)) continue;
    if (stop && since == null) {
      since = at;
      const r = (ev.payload as { reason?: unknown }).reason;
      reason = typeof r === 'string' ? r : null;
    } else if (!stop && since != null) { stoppedMs += Math.max(0, at - since); since = null; reason = null; }
  }
  const now = Math.max(nowMs, start);
  if (since != null) stoppedMs += Math.max(0, now - since);
  const elapsed = Math.max(0, Math.floor((now - start - stoppedMs) / 60000));
  return { elapsed, cap: capMinutes, warn: elapsed >= capMinutes - 5, over: elapsed >= capMinutes, paused: since != null, reason };
}

/**
 * BUILD 3.12 · reduce overs mid-match (rain, light): both sides get the same,
 * fewer overs — an equal cut, as local cricket does, not DLS. Why `to` can't be
 * the match's new overs, or null. `firstDone`: the first innings is over (the
 * chase has started); its balls may then be fewer than the cut (all out), but
 * not more — that is a chase-only cut, which is what DLS is for.
 */
export function reduceOversRefusal(args: { from: number; to: unknown; firstBalls: number; firstDone: boolean; chaseBalls: number }): string | null {
  const { from, to } = args;
  if (typeof to !== 'number' || !Number.isInteger(to) || to < OVERS_MIN || to >= from) {
    return `Reduce to a whole number of overs below ${from}.`;
  }
  if (args.firstDone && args.firstBalls > to * 6) {
    return `The first innings already had more than ${plural(to, 'over')}. Both sides must get the same — cut the chase with the DLS calculator instead.`;
  }
  const bowled = Math.max(args.firstDone ? 0 : args.firstBalls, args.chaseBalls);
  if (bowled > to * 6) {
    const least = Math.ceil(bowled / 6);
    return `${least === 1 ? 'Part of an over has' : `More than ${least - 1} overs have`} been bowled already — reduce to ${least} or more.`;
  }
  return null;
}

/** BUILD 3.12: the overs a match had before they were reduced, or null. */
export function oversReducedFrom(summary: unknown): number | null {
  const from = (summary as { overs_reduced?: { from?: unknown } } | null | undefined)?.overs_reduced?.from;
  return typeof from === 'number' && from > 0 ? from : null;
}

/**
 * BUILD 3.13 · powerplay (display only): the first `overs` overs of an innings.
 * Where `side`'s innings stands against it — its runs and wickets in those
 * overs, whether it is running now (and which over), and whether it's done.
 */
export function powerplayState(
  events: ReadonlyArray<{ event_type: string; payload?: unknown }>,
  side: 'A' | 'B',
  overs: number | null | undefined,
): { runs: number; wickets: number; overNow: number; overs: number; running: boolean; done: boolean } | null {
  if (!overs) return null;
  const limit = overs * 6;
  let balls = 0;
  let runs = 0;
  let wickets = 0;
  for (const ev of events) {
    const p = (ev.payload ?? {}) as { team_side?: unknown; runs?: unknown; wicket_type?: unknown; type?: unknown };
    if ((p.team_side === 'B' ? 'B' : 'A') !== side) continue;
    if (ev.event_type !== 'ball' && ev.event_type !== 'extra' && ev.event_type !== 'wicket') continue;
    if (balls >= limit) break;
    runs += (ev.event_type === 'wicket' ? wicketRuns(p) : Math.max(0, Number(p.runs ?? 0) || 0)) + penaltyRunsOf(p); // BUILD 3.14: a roof penalty · audit #48: a wicket's runs only on a run-out (+ obstructing, L3 FF-S1)
    if (ev.event_type === 'wicket' && isDismissal(p.wicket_type ?? p.type)) wickets += 1;
    if (isBallOfOver(ev.event_type, ev.payload)) balls += 1;
  }
  return { runs, wickets, overNow: Math.min(overs, Math.floor(balls / 6) + 1), overs, running: balls < limit, done: balls >= limit };
}

/**
 * BUILD 3.14 · box cricket: hitting the roof costs the batting side runs (−5).
 * Stored on the ball as `penalty_runs` (a whole number, −1 or less): the side's
 * total takes it; the batter and the bowler don't. 0 on any other event.
 */
export const ROOF_PENALTY = -5;
export function penaltyRunsOf(payload: unknown): number {
  const n = (payload as { penalty_runs?: unknown } | null | undefined)?.penalty_runs;
  return typeof n === 'number' && Number.isInteger(n) && n <= -1 ? n : 0; // Stage 13 · CR3: any penalty
}

// ─── Cricket gap 5 (5 Oct 2026) · a score typed in, not ball by ball ────────
// A tournament where nobody scores on a phone still wants NRR. The organiser
// types each side's runs, wickets and overs (and who batted first); completion
// stores it marked `score_only`. Overs are cricket's o.b (12.3 = 12 overs and
// 3 balls). A chase stops once the target is passed, so the side batting
// second can't have more than the target plus a last-ball no-ball six (7).

export const TYPED_RUNS_MAX = Number.MAX_SAFE_INTEGER; // Stage 13 · CR3: no top

/** Balls from o.b overs (12.3 → 75), or null when it isn't valid o.b. */
export function typedOversToBalls(x: unknown): number | null {
  const s = typeof x === 'number' ? String(x) : typeof x === 'string' ? x.trim() : '';
  if (!/^\d{1,6}(\.\d)?$/.test(s)) return null; // Stage 13 · CR3: any overs (was 99.5)
  const [w, b = '0'] = s.split('.');
  const balls = Number(b);
  if (balls > 5) return null;
  return Number(w) * 6 + balls;
}

export interface TypedInnings { runs: unknown; wickets: unknown; overs: unknown; allOut?: unknown }

/** Why a typed score can't be stored, and which field, or null. */
export function typedScoreRefusal(
  a: TypedInnings, b: TypedInnings,
  opts: { overs: number | null; allOut: { A: number; B: number }; firstBatting: unknown },
): { error: string; field: string } | null {
  if (opts.firstBatting !== 'A' && opts.firstBatting !== 'B') return { error: 'Say which side batted first.', field: 'first_batting_side' };
  const sides = [['A', a], ['B', b]] as const;
  for (const [s, x] of sides) {
    const runs = Number(x.runs);
    if (x.runs === '' || x.runs == null || !Number.isInteger(runs) || runs < 0 || runs > TYPED_RUNS_MAX) {
      return { error: 'Runs must be a whole number, 0 or more.', field: `${s}.runs` };
    }
    const w = Number(x.wickets);
    if (x.wickets === '' || x.wickets == null || !Number.isInteger(w) || w < 0 || w > opts.allOut[s]) {
      return { error: `Wickets must be a whole number from 0 to ${opts.allOut[s]}.`, field: `${s}.wickets` };
    }
    if (x.allOut != null && typeof x.allOut !== 'boolean') return { error: 'All out is yes or no.', field: `${s}.allOut` };
    const balls = typedOversToBalls(x.overs);
    if (balls == null) return { error: 'Overs are written like 12.3 — whole overs, then 0 to 5 balls.', field: `${s}.overs` };
    if (balls === 0 && (runs > 0 || w > 0)) return { error: 'A side that scored runs or lost wickets faced at least one ball.', field: `${s}.overs` };
    if (opts.overs != null && balls > opts.overs * 6) return { error: `No side can bat more than the match's ${plural(opts.overs, 'over')}.`, field: `${s}.overs` };
  }
  // Stage 13 · CR3: no top on the chase (was first innings + 7) — a ball's runs have no top
  // (all-run overthrows, a wide worth the match's own number), so the last ball can pass the target by any amount.
  return null;
}

/** Who won a typed score: more runs; null when level. */
export function typedScoreWinner(a: { runs: unknown }, b: { runs: unknown }): 'A' | 'B' | null {
  const ra = Number(a.runs), rb = Number(b.runs);
  return ra > rb ? 'A' : rb > ra ? 'B' : null;
}

// ─── Cricket gap 9 (5 Oct 2026) · a super over scored ball by ball ──────────
// A tied knockout is decided by super overs scored on the pad: each event
// carries payload.super_over = 1, 2, … . They never count in the match's own
// innings, player stats or NRR. One over a side, two wickets and the side is
// out. The side that batted second bats first; in a second super over, the side
// that batted second in the one before. Level again → another super over.

export const SUPER_OVER_BALLS = 6;
export const SUPER_OVER_ALL_OUT = 2;

type Ev = { event_type: string; payload?: unknown };
type P = Record<string, unknown>;

/** The super over an event belongs to (1, 2, …), or 0 for the match itself. */
export function superOverNumber(payload: unknown): number {
  const n = (payload as P | null | undefined)?.super_over;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : 0;
}

/** The match's own events — what its innings, stats and NRR are made of. */
export function mainEvents<T extends Ev>(events: readonly T[]): T[] {
  return events.filter((e) => superOverNumber(e.payload) === 0);
}

/** One side's runs, legal balls and wickets in these events — the server's own sums. */
export function sideTotals(events: readonly Ev[], side: 'A' | 'B', allOut: number): { runs: number; balls: number; wickets: number } {
  const t = { runs: 0, balls: 0, wickets: 0 };
  for (const e of events) {
    const p = (e.payload ?? {}) as P;
    if ((p.team_side === 'B' ? 'B' : 'A') !== side) continue;
    if (e.event_type === 'ball') { t.runs += Number(p.runs ?? 0) + penaltyRunsOf(p); if (!p.is_extra) t.balls += 1; }
    else if (e.event_type === 'extra') { t.runs += Number(p.runs ?? 0); if (isBallOfOver('extra', p)) t.balls += 1; }
    else if (e.event_type === 'wicket') { t.runs += wicketRuns(p as never); if (isDismissal((p.wicket_type ?? p.type) as string)) t.wickets = Math.min(allOut, t.wickets + 1); if (!p.is_extra) t.balls += 1; } // audit #48
  }
  return t;
}

export interface SuperOverState {
  n: number;
  /** Who bats first in it. */
  first: 'A' | 'B';
  A: { runs: number; balls: number; wickets: number };
  B: { runs: number; balls: number; wickets: number };
  /** Both sides have batted (an over, two wickets, or the target passed). */
  done: boolean;
  /** The side with more runs once done; null while playing or when level. */
  winner: 'A' | 'B' | null;
}

const ended = (t: { balls: number; wickets: number }) => t.balls >= SUPER_OVER_BALLS || t.wickets >= SUPER_OVER_ALL_OUT;

/**
 * Every super over played so far, in order. `matchFirst` is the side that
 * batted first in the match (the other bats first in super over 1).
 */
export function superOversOf(events: readonly Ev[], matchFirst: 'A' | 'B'): SuperOverState[] {
  const max = events.reduce((m, e) => Math.max(m, superOverNumber(e.payload)), 0);
  const out: SuperOverState[] = [];
  let firstOfNext: 'A' | 'B' = matchFirst === 'A' ? 'B' : 'A';
  for (let n = 1; n <= max; n++) {
    const evs = events.filter((e) => superOverNumber(e.payload) === n);
    const first = firstOfNext;
    const second = first === 'A' ? 'B' : 'A';
    const A = sideTotals(evs, 'A', SUPER_OVER_ALL_OUT);
    const B = sideTotals(evs, 'B', SUPER_OVER_ALL_OUT);
    const f = first === 'A' ? A : B, s = second === 'A' ? A : B;
    const done = ended(f) && (ended(s) || s.runs > f.runs);
    const winner = done && A.runs !== B.runs ? (A.runs > B.runs ? 'A' : 'B') : null;
    out.push({ n, first, A, B, done, winner });
    firstOfNext = second; // ICC: the side that batted second bats first next time
  }
  return out;
}

/** "Lions won the super over (14–9)", "Lions won the 2nd super over (8–6)". */
export function superOverPlayedText(winnerName: string, so: SuperOverState): string {
  const w = so.winner === 'A' ? so.A.runs : so.B.runs;
  const l = so.winner === 'A' ? so.B.runs : so.A.runs;
  return `${winnerName} won the ${so.n > 1 ? `${ordinal(so.n)} ` : ''}super over (${w}–${l})`; // audit #138: 21st, 22nd, 23rd
}

/** Cricket gap 9: how a tied knockout is settled when no (more) super overs can be played. */
export type TieFallback = 'seed' | 'boundaries' | 'toss';
export const TIE_FALLBACKS: readonly TieFallback[] = ['seed', 'boundaries', 'toss'];

/** Fours and sixes off the bat for each side, in these events (the match and its super overs). */
export function boundariesOf(events: readonly Ev[]): { A: number; B: number } {
  const out = { A: 0, B: 0 };
  for (const e of events) {
    if (e.event_type !== 'ball') continue;
    const p = (e.payload ?? {}) as P;
    const r = Number(p.runs ?? 0);
    if ((r === 4 && p.boundary !== false) || r === 6) out[p.team_side === 'B' ? 'B' : 'A'] += 1; // audit #136: a run four is no boundary
  }
  return out;
}

/** "Lions went through on boundaries (14–11)", "… as the higher seed", "Lions won the toss". */
export function tieFallbackText(winnerName: string, how: TieFallback, b?: { w: number; l: number }): string {
  if (how === 'boundaries') return `${winnerName} went through on boundaries${b ? ` (${b.w}–${b.l})` : ''}`;
  if (how === 'toss') return `${winnerName} won the toss`;
  return `${winnerName} went through as the higher seed`;
}

// ─── Stage 15 follow-up · a best-of-N cricket series (the BB6 / CH7 series engine) ───
//
// One fixture, several full matches. Each game's deliveries carry `game: n`
// (untagged = game 1); a game ends with a note { kind: 'game_end', game: n,
// winner: 'A' | 'B' | null, next_first?: 'A' | 'B', super_over_runs?: { A, B } } — the winner from its
// result (a super over, an award), and who bats first in the next game. N-R3A-2: a super over
// typed in (played but not on this phone) keeps its runs on the note.

/** The game a cricket event belongs to (1 when untagged). */
export function cricketGameOf(payload: unknown): number {
  const n = (payload as P | null | undefined)?.game;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : 1;
}

export type CricketGameEnd = { game: number; winner: 'A' | 'B' | null; nextFirst: 'A' | 'B' | null; superOver?: { A: number; B: number } };

/** N-R3A-2: a game-end note's typed super over, when it is a real one (whole runs, not level). */
export function gameEndSuperOver(p: unknown): { A: number; B: number } | null {
  const so = (p as P | null | undefined)?.super_over_runs as { A?: unknown; B?: unknown } | undefined; // not `super_over` — that numbers a super over's balls
  return so && validSuperOver(so.A, so.B) ? { A: so.A as number, B: so.B as number } : null;
}

/** The series so far: each finished game, games won, the game in play, and the winner once a side has a majority of `games`. */
export function cricketSeries(events: readonly Ev[], games: number): {
  ends: CricketGameEnd[]; wonA: number; wonB: number; current: number; decided: 'A' | 'B' | null; need: number;
  /** N-INV1-R2-1: every game played (a no result counts as played). */
  finished: boolean;
  /** N-INV1-R2-1: how it ends — decided, or once every game is played the side with more games, else a drawn series. */
  settled: 'A' | 'B' | 'draw' | null;
} {
  const ends: CricketGameEnd[] = [];
  for (const e of events) {
    const p = (e.payload ?? {}) as P;
    if (e.event_type !== 'note' || p.kind !== 'game_end') continue;
    const so = gameEndSuperOver(p);
    ends.push({ game: ends.length + 1, winner: p.winner === 'A' || p.winner === 'B' ? p.winner : null, nextFirst: p.next_first === 'A' || p.next_first === 'B' ? p.next_first : null, ...(so ? { superOver: so } : {}) });
  }
  const need = Math.floor(games / 2) + 1;
  const wonA = ends.filter((x) => x.winner === 'A').length; const wonB = ends.filter((x) => x.winner === 'B').length;
  const decided = wonA >= need ? 'A' : wonB >= need ? 'B' : null;
  const finished = ends.length >= games;
  const settled = decided ?? (finished ? (wonA > wonB ? 'A' : wonB > wonA ? 'B' : 'draw') : null);
  return { ends, wonA, wonB, current: decided ? ends.length : Math.min(games, ends.length + 1), decided, need, finished, settled };
}

/** One game's events (its deliveries and its super overs), without the game-end notes. */
export function cricketGameEvents<T extends Ev>(events: readonly T[], game: number): T[] {
  return events.filter((e) => cricketGameOf(e.payload) === game && !(e.event_type === 'note' && (e.payload as P | null | undefined)?.kind === 'game_end'));
}
