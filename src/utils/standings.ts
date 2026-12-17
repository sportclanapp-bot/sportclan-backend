import { unfinishedGamePoints, unfinishedSetGames } from './tennisGames';
import { tournamentPerformance } from './tpr'; // CH-3 B
// SC-89: shared group-standings ranking ladder, used by BOTH the qualification
// path (maybeSeedKnockout) and the display path (getTournamentStandings) so they
// always agree.
//
// Ladder: Points → [configured tiebreaker_rules OR default: head-to-head →
// score-difference → score-scored] → team_id (final deterministic terminator).
// Points is always the primary key; team_id guarantees a total order so nothing
// ever strands. Head-to-head is a mini-table computed among ONLY the currently
// tied teams, recomputed as the tie shrinks (standard cascade).
//
// Points model: win = 3, draw = 1, loss = 0 unless the tournament has a points
// template (BUILD 4.1, pointsFor). A *completed* match with no
// winner_team_id is a draw. Per-team scores come from score_summary
// (team_a_score / team_b_score, or A.score / B.score) — populated by the live
// scorer; absent for organiser fixture-editor results, which then contribute 0
// to score-diff (it simply falls through to the next criterion).

export type GMatch = {
  team_a_id: string | null;
  team_b_id: string | null;
  winner_team_id: string | null;
  status?: string | null;
  score_summary?: any;
  /** Allotted overs per side (cricket). Needed for the ICC all-out rule below. */
  overs?: number | null;
  /** Stage 12 · CH1: the round (a Swiss's progressive score; the order of unplayed rounds). */
  round?: number | null;
};

export type TeamStat = {
  id: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  points: number;
  scored: number;
  conceded: number;
  diff: number;
  /** BUILD 4.1 · no-results counted (only when the template scores them). */
  noResult: number;
  // SC-376 · net run rate inputs. Accumulated across the whole tournament and
  // divided ONCE at the end — NRR is a rate over aggregate runs and aggregate
  // overs, never an average of per-match rates.
  runsScored: number;
  oversFaced: number;
  runsConceded: number;
  oversBowled: number;
  /**
   * FF-NRR (Dipak, 1 Dec 2026, option A): the same overs in whole legal balls —
   * what the exact NRR is worked out from (oversFaced = ballsFaced / 6).
   */
  ballsFaced: number;
  ballsBowled: number;
  /**
   * runsScored/oversFaced − runsConceded/oversBowled, for DISPLAY: the exact
   * value rounded half away from zero to 3 decimals. null when no overs are
   * known. Order and tie-breaks use the exact value (nrrExact), not this.
   */
  nrr: number | null;
  /**
   * Badminton gap 10 · rally points: every game's points, won and lost (from
   * score_summary.A/B.sets), for BWF's "points difference" tie-break. 0 for a
   * sport or match without them.
   */
  rallyFor: number;
  rallyAgainst: number;
  rallyDiff: number;
  /** Badminton 7.16 · games won and lost (every game of every rubber of a tie). */
  gamesFor: number;
  gamesAgainst: number;
  gamesDiff: number;
  /**
   * Stage 15 · BB5 · FIBA 3x3 D.1: points scored, each game capped at 21, over
   * the games that count — a forfeit win is left out; a forfeit loss counts as 0.
   */
  cappedFor: number;
  cappedGames: number;
};

/**
 * Leading (possibly negative) number of a score value; 0 when absent/non-numeric.
 * BUILD 1.6: a chess half point reads as one — 0.5, "0.5", "½", "1½". It used to
 * take the leading integer only, so a draw's ½ counted as 0 in the score tiebreaks.
 */
export function parseScoreNum(x: any): number {
  if (x == null) return 0;
  const m = String(x).match(/-?\d+(?:\.\d+)?½?|½/u);
  if (!m) return 0;
  if (m[0] === '½') return 0.5;
  if (!m[0].endsWith('½')) return Number(m[0]);
  const whole = Number(m[0].slice(0, -1));
  return m[0].startsWith('-') ? whole - 0.5 : whole + 0.5;
}

/**
 * Points for a result. BUILD 1.6: chess is 1 / ½ / 0; every other sport 3 / 1 / 0.
 * BUILD 4.1: a tournament's points template (settings.points) can also score a
 * no-result (null = not counted, as before), a walkover (null = as a win / loss)
 * and, for volleyball, a win by its set score (`sets`: a straight win, or one
 * that went the distance — the loser one set short).
 */
export type PointsModel = {
  win: number; draw: number; loss: number;
  noResult?: number | null;
  walkoverWin?: number | null;
  walkoverLoss?: number | null;
  sets?: { straight: [number, number]; decider: [number, number] } | null;
  /** Stage 16 · HK1: a level match decided by a shoot-out / super over — winner's and loser's points (null = as a win / loss). */
  shootoutWin?: number | null;
  shootoutLoss?: number | null;
  /** 4b-TT-1 (ITTF 3.7.5.1): the loser's points for a match it retired from or was defaulted in (null = as a loss). */
  unfinishedLoss?: number | null;
};
export const DEFAULT_POINTS: PointsModel = { win: 3, draw: 1, loss: 0 };
export const CHESS_POINTS: PointsModel = { win: 1, draw: 0.5, loss: 0 };
export function pointsModelFor(sportSlug?: string | null): PointsModel {
  return String(sportSlug ?? '').trim().toLowerCase() === 'chess' ? CHESS_POINTS : DEFAULT_POINTS;
}

/** BUILD 4.1 · a tournament's points: its template when it has one, else the sport's default above. */
export function pointsFor(sportSlug: string | null | undefined, settings?: any): PointsModel {
  const p = settings && typeof settings === 'object' ? settings.points : null;
  if (p && typeof p === 'object' && typeof p.win === 'number' && typeof p.draw === 'number' && typeof p.loss === 'number') return p as PointsModel;
  return pointsModelFor(sportSlug);
}

/** Badminton gap 10: each side's rally points over the games played (0 when the summary has none). */
export function rallyPointsOf(m: GMatch): { a: number; b: number } {
  const ss: any = m.score_summary ?? {};
  const sum = (x: unknown) => (Array.isArray(x) ? x.reduce((n: number, v: unknown) => n + (Number.isFinite(Number(v)) ? Number(v) : 0), 0) : 0);
  // A walkover played no rallies — N-Q070: but a volleyball one in straight sets counts each set to nil.
  if (ss.walkover === true && ss.walkover_sets !== true) return { a: 0, b: 0 };
  const u = unfinishedSetGames(ss); // N-R7-S11: a tennis set left unfinished (retired, defaulted, time called)
  const v = unfinishedGamePoints(ss); // N-R7-S16: a rally game left unfinished
  return { a: sum(ss?.A?.sets) + u.a + v.a, b: sum(ss?.B?.sets) + u.b + v.b };
}

/** Badminton 7.16: games each side won, from the games' points (0 for a walkover). */
export function gamesWonOf(m: GMatch): { a: number; b: number } {
  const ss: any = m.score_summary ?? {};
  if (ss.walkover === true) return { a: 0, b: 0 };
  const A = Array.isArray(ss?.A?.sets) ? ss.A.sets.map(Number) : [];
  const B = Array.isArray(ss?.B?.sets) ? ss.B.sets.map(Number) : [];
  let a = 0, b = 0;
  for (let i = 0; i < Math.min(A.length, B.length); i++) { if (A[i] > B[i]) a++; else if (B[i] > A[i]) b++; }
  return { a, b };
}

function scoresOf(m: GMatch): { a: number; b: number } {
  const ss: any = m.score_summary ?? {};
  // N-FMT-5 (launch test plan): a best-of-N series' score is games won — the table's goals (and
  // GD) are each game's goals, summed (a series won 1–0, 1–1 is 2–1, not 2–0).
  if (ss.tie?.series === true && Array.isArray(ss?.A?.sets) && Array.isArray(ss?.B?.sets) && ss.walkover !== true) {
    const sum = (x: unknown[]) => x.reduce((n: number, v) => n + (Number.isFinite(Number(v)) ? Number(v) : 0), 0);
    return { a: sum(ss.A.sets), b: sum(ss.B.sets) };
  }
  // Q54 (Dipak, 21 Nov 2026: A) · N-R7-S37: a set sport's best-of-N series (volleyball; its games are
  // keyed G1, G2… as tieCore's seriesSpec makes them) counts every set inside the games (7–5), so set
  // difference works as in a normal league — it counted the games (2–1).
  const games = Array.isArray(ss.rubbers) ? ss.rubbers as any[] : [];
  if (ss.tie && ss.tie.series !== true && ss.walkover !== true && games.length && games.every((g) => /^G\d+$/.test(String(g?.key ?? '')) && Number.isFinite(Number(g?.A)) && Number.isFinite(Number(g?.B)))) {
    return { a: games.reduce((n: number, g) => n + Number(g.A), 0), b: games.reduce((n: number, g) => n + Number(g.B), 0) };
  }
  return {
    a: parseScoreNum(ss.team_a_score ?? ss?.A?.score),
    b: parseScoreNum(ss.team_b_score ?? ss?.B?.score),
  };
}

// ── SC-376 · net run rate ──────────────────────────────────────────────────
// THE BUG THIS REPLACES: the standings table DISPLAYED NRR but ranked on
// `scored - conceded`, a raw run difference, because mapRule sent 'nrr' to
// score_diff and rankTeams had no concept of a rate. A side making 300 off 40
// overs has a better NRR than one making 310 off 60, but a worse run
// difference — so the order could contradict the column the user was reading.
// NRR now lives HERE, in the one function both the display and the ranking
// call, so the two cannot drift apart again (the SC-89 invariant).
//
// Overs for a side come from, in order:
//   1. an explicit flat `team_a_overs` / `team_b_overs` (organiser fixture editor)
//   2. the live scorer's legal-delivery count: balls / 6
// and neither being present means the overs are UNKNOWN for that match, so it
// contributes nothing to NRR. It is not guessed — a fabricated divisor produces
// a confident wrong number, which is worse than an absent one.

/** Overs as a real number from cricket's `o.b` notation: 4.3 overs = 4.5 overs. */
export function parseOversNum(x: any): number | null {
  if (x == null) return null;
  const n = Number(String(x).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  const whole = Math.floor(n);
  const balls = Math.round((n - whole) * 10);
  if (balls >= 6) return n;            // already decimal overs, not o.b notation
  return whole + balls / 6;
}

/**
 * FF-NRR: overs as whole legal balls. A value whose ball digit (the first
 * decimal, rounded) is 6 or more is taken as decimal overs and becomes the
 * nearest whole ball (37.8333… → 227, as the chase's balls are, chaseBalls);
 * anything else is `o.b` notation, exact (4.3 overs = 27 balls). So a decimal
 * value with a low ball digit reads as o.b: "37.1666" is 37.2 overs = 224 balls,
 * not 223 (FF-L3-N3; the ambiguity parseOversNum always had — writers store o.b).
 */
export function parseOversBalls(x: any): number | null {
  if (x == null) return null;
  const n = Number(String(x).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  const whole = Math.floor(n);
  const balls = Math.round((n - whole) * 10);
  if (balls >= 6) return Math.round(n * 6); // decimal overs, not o.b notation
  return whole * 6 + balls;
}

type SideRuns = { runs: number; overs: number | null };
type SideBalls = { runs: number; balls: number | null };

/**
 * Runs and overs actually used by each side of a cricket fixture.
 *
 * ICC all-out rule: a side dismissed inside its allotted overs is treated as
 * having batted the FULL quota, so being bowled out cheaply cannot flatter its
 * run rate. Applied only when the quota (`matches.overs`) is known.
 */
/** Audit #71: a side is all out when its summary says so; older rows that don't say: 10 wickets. */
function isAllOut(nested: any): boolean {
  if (typeof nested?.all_out === 'boolean') return nested.all_out;
  const at = Number(nested?.all_out_at);
  const w = Number(nested?.wickets ?? 0);
  return Number.isFinite(at) && at > 0 ? w >= at : w >= 10;
}

/**
 * Audit #59 · ICC: NRR counts only matches played to a result — not a walkover,
 * an award (an unfinished chase or an organiser's award), an organiser's
 * "result stands" on an unfinished match, or a no-result.
 */
export function countsForNrr(m: GMatch): boolean {
  const ss: any = m.score_summary ?? {};
  if (m.status && m.status !== 'completed') return false;
  if (ss.walkover === true || ss.awarded === true || ss.no_result === true) return false;
  const kind = ss.decision?.kind;
  return kind !== 'awarded' && kind !== 'stands';
}

export function inningsOf(m: GMatch): { a: SideRuns; b: SideRuns } {
  const { a, b } = inningsBallsOf(m);
  const side = (x: SideBalls): SideRuns => ({ runs: x.runs, overs: x.balls == null ? null : x.balls / 6 });
  return { a: side(a), b: side(b) };
}

/**
 * FF-NRR: each side's runs and the legal balls it is charged with (whole balls),
 * by the same rules as always — the flat overs, else the scorer's ball count;
 * all out → the full quota (ICC); a series sums its games; DLS charges the set overs.
 */
export function inningsBallsOf(m: GMatch): { a: SideBalls; b: SideBalls } {
  const ss: any = m.score_summary ?? {};
  const allotted = typeof m.overs === 'number' && m.overs > 0 ? Math.round(m.overs * 6) : null; // in balls

  const sideOf = (flatScore: any, flatOvers: any, nested: any): SideBalls => {
    const runs = parseScoreNum(flatScore ?? nested?.score ?? nested?.runs);
    let overs = parseOversBalls(flatOvers); // in balls
    if (overs == null && nested?.balls != null && Number.isFinite(Number(nested.balls))) {
      overs = Math.round(Number(nested.balls));
    }
    // All out → charge the full quota (ICC).
    // BUILD 1.3: all out is the side's own all-out count (line-up − 1), which
    // the summary records as all_out. Audit #71: a summary that says (all_out
    // true/false, or all_out_at) is believed — a 12-a-side side with 10 down
    // isn't all out; 10 wickets stays the rule only for older rows that don't say.
    if (allotted != null && isAllOut(nested)) overs = allotted;
    return { runs, balls: overs };
  };

  // Stage 15 follow-up: a cricket best-of-N series — every game's runs and overs, not only the last game's
  // (an all-out side is charged the full overs of that game, as for any match).
  const games: any[] | null = ss?.tie?.series === true && Array.isArray(ss.rubbers) && ss.rubbers.some((g: any) => g?.ballsA != null) ? ss.rubbers : null;
  if (games) {
    const sum = (side: 'A' | 'B'): SideBalls => {
      let runs = 0; let overs = 0; let known = false; // overs: in balls
      for (const g of games) {
        const balls = Number(g?.[`balls${side}`]);
        runs += Number(g?.[`runs${side}`] ?? 0) || 0;
        if (allotted != null && g?.[`allOut${side}`] === true) { overs += allotted; known = true; }
        else if (Number.isFinite(balls)) { overs += Math.round(balls); known = true; }
      }
      return { runs, balls: known ? overs : null };
    };
    return { a: sum('A'), b: sum('B') };
  }
  const out = {
    a: sideOf(ss.team_a_score, ss.team_a_overs, ss?.A),
    b: sideOf(ss.team_b_score, ss.team_b_overs, ss?.B),
  };
  // Audit #59 · ICC NRR for a DLS match: the chase is charged the overs it was
  // set (its full revised overs if all out), and the side batting first is
  // credited with one run fewer than the revised target off those same overs.
  const dlsOvers = Number(ss?.dls_overs);
  const dlsTarget = Number(ss?.dls_target);
  const chaser = ss?.dls_chaser === 'A' || ss?.dls_chaser === 'B' ? ss.dls_chaser as 'A' | 'B' : null;
  if (ss?.dls_applied && chaser && Number.isFinite(dlsOvers) && dlsOvers > 0 && Number.isFinite(dlsTarget) && dlsTarget > 0) {
    const ch = chaser === 'A' ? out.a : out.b;
    const df = chaser === 'A' ? out.b : out.a;
    const dlsBalls = Math.round(dlsOvers * 6);
    if (isAllOut(chaser === 'A' ? ss?.A : ss?.B) || ch.balls == null) ch.balls = dlsBalls;
    df.runs = dlsTarget - 1; df.balls = dlsBalls;
  }
  return out;
}

// ── FF-NRR · exact net run rate (Dipak, 1 Dec 2026, option A) ───────────────
// NRR = runs for / overs faced − runs against / overs bowled. In balls it is the
// fraction 6·(runsFor·ballsBowled − runsAgainst·ballsFaced) / (ballsFaced·ballsBowled),
// worked out exactly in BigInt. The table's order, its tie-breaks and the best
// next-placed teams across groups compare these fractions; the 3-decimal figure is
// for display only, rounded half away from zero (2.3125 → 2.313, −2.3125 → −2.313).
// It used to be overs summed as floating-point fractions and the ROUNDED figure
// ordered the table, so an exact 2.3125 could show 2.312, and two different rates
// that round alike were level.

/** An exact fraction, den > 0. */
export type NrrFraction = { num: bigint; den: bigint };
type Frac = { n: bigint; d: bigint };
const B0 = BigInt(0); const B1 = BigInt(1); const B2 = BigInt(2); const B6 = BigInt(6); const B10 = BigInt(10); const B1000 = BigInt(1000);

/** A finite number as the exact fraction of its shortest decimal form (runs are whole numbers). */
function fracOf(x: number): Frac | null {
  if (!Number.isFinite(x)) return null;
  if (Number.isSafeInteger(x)) return { n: BigInt(x), d: B1 };
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(x));
  if (!m) return null; // exponent form: no real run or ball count
  const digits = m[3] ?? '';
  let d = B1;
  for (let i = 0; i < digits.length; i++) d *= B10;
  const n = BigInt(m[2]! + digits);
  return { n: m[1] ? -n : n, d };
}

type NrrInputs = Partial<Pick<TeamStat, 'runsScored' | 'runsConceded' | 'ballsFaced' | 'ballsBowled' | 'oversFaced' | 'oversBowled'>>;

/** The exact NRR from runs and balls (overs → nearest whole ball when no balls are given), or null with no overs. */
function nrrFromInputs(s: NrrInputs): NrrFraction | null | undefined {
  const ballsOf = (balls: unknown, overs: unknown): number | null =>
    typeof balls === 'number' ? balls : typeof overs === 'number' ? Math.round(overs * 6) : null;
  const bf = ballsOf(s.ballsFaced, s.oversFaced);
  const bb = ballsOf(s.ballsBowled, s.oversBowled);
  if (bf == null || bb == null) return undefined; // no balls or overs on the row at all
  if (!(bf > 0) || !(bb > 0)) return null;
  const rf = fracOf(s.runsScored ?? 0); const ra = fracOf(s.runsConceded ?? 0);
  const f = fracOf(bf); const b = fracOf(bb);
  if (!rf || !ra || !f || !b) return null;
  // rf = a/bq, ra = c/dq, bf = e/fq, bb = g/hq →
  // 6·(rf·bb − ra·bf)/(bf·bb) = 6·(a·g·dq·fq − c·e·bq·hq) / (bq·dq·e·g)
  const num = B6 * (rf.n * b.n * ra.d * f.d - ra.n * f.n * rf.d * b.d);
  const den = rf.d * ra.d * f.n * b.n;
  return { num, den };
}

/**
 * FF-NRR · a row's exact NRR, from its runs and balls (or overs). null: no NRR.
 * FF-L3-N2: never from the 3-decimal `nrr` figure — a rounded value ranked as if
 * it were exact is the bug this replaces; a row without balls or overs has none.
 */
export function nrrExact(s: NrrInputs | null | undefined): NrrFraction | null {
  return s ? nrrFromInputs(s) ?? null : null;
}

/** FF-NRR · −1, 0 or 1 as exact NRR x is below, equal to or above y. */
export function compareNrr(x: NrrFraction, y: NrrFraction): number {
  const l = x.num * y.den; const r = y.num * x.den;
  return l < r ? -1 : l > r ? 1 : 0;
}

/** FF-NRR · the display figure: the exact value rounded half away from zero to 3 decimals. */
export function nrrDisplay(x: NrrFraction): number {
  const neg = x.num < B0;
  const mag = neg ? -x.num : x.num;
  const k = (mag * B1000 * B2 + x.den) / (B2 * x.den); // floor(|v|·1000 + ½)
  if (k === B0) return 0;
  const v = Number(k) / 1000;
  return neg ? -v : v;
}

/**
 * FF-NRR · each team's place in exact-NRR order among `ids`, as a number that
 * orders and ties exactly as the fractions do (0 the lowest, equal rates equal);
 * −1 for a team with none (audit #60: below every team that has one, a negative
 * one included). Teams that all lack one stay level, so a sport without overs
 * (SC-376) falls straight through to the next step — goal difference for football.
 */
function nrrRankKeys(ids: string[], rowOf: (id: string) => NrrInputs | null | undefined): Map<string, number> {
  const withRate = ids.map((id) => ({ id, x: nrrExact(rowOf(id)) })).filter((e): e is { id: string; x: NrrFraction } => e.x != null);
  withRate.sort((p, q) => compareNrr(p.x, q.x));
  const keys = new Map<string, number>(ids.map((id) => [id, -1]));
  let rank = -1;
  withRate.forEach((e, i) => {
    if (i === 0 || compareNrr(withRate[i - 1]!.x, e.x) !== 0) rank++;
    keys.set(e.id, rank);
  });
  return keys;
}

/**
 * The NRR of a completed table row for display (3 decimals, half away from zero,
 * from the exact value), or null when no overs were ever recorded.
 */
export function netRunRate(s: NrrInputs): number | null {
  const x = nrrFromInputs(s);
  return x ? nrrDisplay(x) : null;
}

/** A walkover: marked on its summary (SC-254), or an abandoned match that still has a winner. */
function isWalkover(m: GMatch): boolean {
  return m.score_summary?.walkover === true || (m.status === 'abandoned' && !!m.winner_team_id);
}

/**
 * BUILD 4.1 · [winner's, loser's] points for a decided match. A walkover takes
 * the template's walkover values when it has them; volleyball's set-score
 * template scores a win that went the distance (the loser one set short of the
 * winner) apart from a straight one.
 */
/**
 * Stage 16 · HK1: a match that ended level and was decided by a tie-break — a
 * shoot-out (football, hockey), a super over or its fallback (cricket), a chess
 * tie-break game. (A series' games are its own; the series isn't one of these.)
 */
export function decidedByTieBreak(m: GMatch): boolean {
  const ss: any = m.score_summary ?? {};
  if (ss.tie?.series) return false;
  if (ss.shootout || ss.super_over || ss.tie_decided_by || ss.chess_tiebreak) return true;
  const sos = Array.isArray(ss.super_overs) ? ss.super_overs : [];
  return sos.length > 0 && !!sos[sos.length - 1]?.winner;
}

/**
 * 4b-TT-1 (table tennis 4b re-audit, 6 Dec 2026): a match its loser didn't finish — retired, or defaulted during play
 * (completeMatch marks the summary `retired` / `defaulted`; a team tie's retired rubber isn't the tie's). ITTF 3.7.5.1:
 * "0 for a loss in an unplayed or unfinished match" — the template's `unfinishedLoss`, when it has one.
 */
function endedUnfinished(m: GMatch): boolean {
  const ss: any = m.score_summary ?? {};
  return !!ss.retired || !!ss.defaulted;
}

function resultPoints(m: GMatch, pts: PointsModel, winnerScore: number, loserScore: number): [number, number] {
  const base = resultPointsAsPlayed(m, pts, winnerScore, loserScore);
  return pts.unfinishedLoss != null && !isWalkover(m) && endedUnfinished(m) ? [base[0], pts.unfinishedLoss] : base;
}

function resultPointsAsPlayed(m: GMatch, pts: PointsModel, winnerScore: number, loserScore: number): [number, number] {
  // Stage 16 · HK1: the organiser's points for a tie-break win / loss (blank = as a win / loss, as before).
  if ((pts.shootoutWin != null || pts.shootoutLoss != null) && !isWalkover(m) && decidedByTieBreak(m)) {
    return [pts.shootoutWin ?? pts.win, pts.shootoutLoss ?? pts.loss];
  }
  if (isWalkover(m)) {
    const straight = pts.sets?.straight;
    return [pts.walkoverWin ?? straight?.[0] ?? pts.win, pts.walkoverLoss ?? straight?.[1] ?? pts.loss];
  }
  if (pts.sets) {
    // Stage 11 · PB3: a team tie won in its deciding match (MLP's DreamBreaker:
    // 2 to the winner, 1 to the loser) — else volleyball's set score.
    const tie = m.score_summary?.tie;
    // N-R7-S14 (SPP1-TEN-121): a first-to tie won by one rubber in its last match (Davis Cup 3–2) went the distance too.
    const wonByOne = (w: number, l: number) => w > 1 && l === w - 1;
    const tieRubbers = (x: any) => { const a = Number(x?.rubbersA); const b = Number(x?.rubbersB); return Number.isFinite(a) && Number.isFinite(b) ? wonByOne(Math.max(a, b), Math.min(a, b)) : false; };
    const decider = tie && typeof tie === 'object' ? tie.decider === true || (tie.win === 'first' && tieRubbers(tie)) : wonByOne(winnerScore, loserScore);
    return decider ? pts.sets.decider : pts.sets.straight;
  }
  return [pts.win, pts.loss];
}

/**
 * Per-team stats over `matches`. When `scope` is given, only matches between two
 * teams both in `scope` are counted (used to build the head-to-head mini-table).
 */
export function computeStats(
  teamIds: string[], matches: GMatch[], scope?: Set<string>, pts: PointsModel = DEFAULT_POINTS,
): Map<string, TeamStat> {
  const table = new Map<string, TeamStat>();
  for (const id of teamIds) {
    table.set(id, {
      id, played: 0, won: 0, drawn: 0, lost: 0, points: 0, scored: 0, conceded: 0, diff: 0, noResult: 0,
      runsScored: 0, oversFaced: 0, runsConceded: 0, oversBowled: 0, ballsFaced: 0, ballsBowled: 0, nrr: null, rallyFor: 0, rallyAgainst: 0, rallyDiff: 0, gamesFor: 0, gamesAgainst: 0, gamesDiff: 0, cappedFor: 0, cappedGames: 0,
    });
  }
  for (const m of matches) {
    const a = m.team_a_id;
    const b = m.team_b_id;
    // BUILD 4.15: a Swiss bye — one player, marked on its summary — is a win's
    // points and a game played. (A knockout bye isn't marked: it only advances.)
    if (a && !b && !scope && m.score_summary?.bye === true && m.status === 'completed' && table.has(a)) {
      const r = table.get(a)!;
      // Stage 12 · CH2: a bye asked for — half a point ('half'), nothing ('zero',
      // also "absent this round"), or a full one; the pairing's own bye is a win.
      const kind = m.score_summary?.bye_kind;
      if (kind === 'half') { r.played++; r.drawn++; r.points += pts.draw; } // audit #69: a draw is a game on the table (W + D + L = P)
      else if (kind === 'zero') { /* not played, no points */ }
      else { r.played++; r.won++; r.points += pts.win; }
      continue;
    }
    if (!a || !b || !table.has(a) || !table.has(b)) continue;
    if (scope && (!scope.has(a) || !scope.has(b))) continue;
    // Only decided/played matches count. A completed match with no winner = draw.
    const terminal = m.status === 'completed' || m.status === 'abandoned';
    if (!terminal && !m.winner_team_id) continue;
    // BUILD 1.4: an abandoned match with no winner is a no-result — not a
    // played match, no points (the per-sport points template, BUILD 4.1, can
    // give points for one). It used to count as a 1-1 draw here while the
    // server's table left it out, so the crowned champion and the table could
    // disagree. An abandoned match WITH a winner is a walkover: a win.
    // BUILD 4.1: a template that scores a no-result counts it as played, with
    // those points each — and nothing else (no scores, no run rate).
    if (m.status === 'abandoned' && !m.winner_team_id) {
      if (pts.noResult == null) continue;
      const ra = table.get(a)!;
      const rb = table.get(b)!;
      ra.played++; rb.played++; ra.noResult++; rb.noResult++;
      ra.points += pts.noResult; rb.points += pts.noResult;
      continue;
    }
    const ra = table.get(a)!;
    const rb = table.get(b)!;
    const { a: sa, b: sb } = scoresOf(m);
    ra.played++; rb.played++;
    ra.scored += sa; ra.conceded += sb;
    rb.scored += sb; rb.conceded += sa;
    const rp = rallyPointsOf(m); // badminton gap 10
    ra.rallyFor += rp.a; ra.rallyAgainst += rp.b;
    rb.rallyFor += rp.b; rb.rallyAgainst += rp.a;
    const gw = gamesWonOf(m); // badminton 7.16
    ra.gamesFor += gw.a; ra.gamesAgainst += gw.b;
    rb.gamesFor += gw.b; rb.gamesAgainst += gw.a;
    // Stage 15 · BB5: 3x3's capped average — a forfeit's winner leaves it out, its loser counts 0.
    if (isWalkover(m)) {
      const loser = m.winner_team_id === a ? rb : m.winner_team_id === b ? ra : null;
      if (loser) loser.cappedGames += 1;
    } else {
      ra.cappedFor += Math.min(sa, 21); ra.cappedGames += 1;
      rb.cappedFor += Math.min(sb, 21); rb.cappedGames += 1;
    }
    if (m.winner_team_id === a || m.winner_team_id === b) {
      const [w, l] = m.winner_team_id === a ? [ra, rb] : [rb, ra];
      const [wp, lp] = resultPoints(m, pts, m.winner_team_id === a ? sa : sb, m.winner_team_id === a ? sb : sa);
      w.won++; w.points += wp; l.lost++; l.points += lp;
    }
    else { ra.drawn++; rb.drawn++; ra.points += pts.draw; rb.points += pts.draw; }

    // SC-376: NRR inputs. Only counted when BOTH sides' overs are known —
    // half a fixture would put runs into the numerator with no matching
    // denominator and silently skew the rate.
    // FF-NRR: in whole balls (exact); the overs follow from them.
    const inn = inningsBallsOf(m);
    if (countsForNrr(m) && inn.a.balls != null && inn.b.balls != null && (inn.a.balls > 0 || inn.b.balls > 0)) {
      ra.runsScored += inn.a.runs; ra.ballsFaced += inn.a.balls;
      ra.runsConceded += inn.b.runs; ra.ballsBowled += inn.b.balls;
      rb.runsScored += inn.b.runs; rb.ballsFaced += inn.b.balls;
      rb.runsConceded += inn.a.runs; rb.ballsBowled += inn.a.balls;
    }
  }
  for (const r of table.values()) {
    r.diff = r.scored - r.conceded;
    r.rallyDiff = r.rallyFor - r.rallyAgainst;
    r.gamesDiff = r.gamesFor - r.gamesAgainst;
    r.oversFaced = r.ballsFaced / 6; r.oversBowled = r.ballsBowled / 6;
    r.nrr = netRunRate(r);
  }
  return table;
}

type Criterion = 'points' | 'wins' | 'score_diff' | 'score_scored' | 'head_to_head' | 'score_rate' | 'score_ratio' | 'buchholz' | 'sonneborn_berger' | 'points_diff' | 'games_diff' | 'fair_play' | 'points_won' | 'points_pct' | 'played' | 'points_ratio' | 'win_ratio' | 'avg_points_capped'
  // Stage 12 · CH1 · FIDE C.07 (2026): Buchholz Cut-1 and Median-1, wins with Black, games with Black, progressive score, average rating of opponents; CH9 · Koya.
  | 'buchholz_cut1' | 'buchholz_median' | 'wins_black' | 'games_black' | 'progressive' | 'aro' | 'koya'
  // CH-3 B (Dipak, 4 Dec 2026): the tournament performance rating (utils/tpr).
  | 'tpr'
  // Stage 10 · TT4: counted only in the matches between the tied teams.
  | 'h2h_score_diff' | 'h2h_score_scored' | 'h2h_score_ratio' | 'h2h_points_diff' | 'h2h_points_ratio'
  // F-T-1 (table tennis, 4 Dec 2026) · ITTF 3.7.5.4: in a team event, games won ÷ lost between the tied (across every rubber).
  | 'h2h_games_ratio'
  // Stage 11 follow-up · USA Pickleball 15.B.4: point difference against the next-placed team.
  | 'points_diff_vs_next'
  // BD-12 (Dipak, 3 Dec 2026: A) · BWF GCR 16.2: head-to-head only when exactly two are level.
  | 'h2h_two';
const BETWEEN: Record<'h2h_score_diff' | 'h2h_score_scored' | 'h2h_score_ratio' | 'h2h_games_ratio' | 'h2h_points_diff' | 'h2h_points_ratio', (s: TeamStat) => number> = {
  h2h_score_diff: (s) => s.diff,
  h2h_score_scored: (s) => s.scored,
  h2h_score_ratio: (s) => (s.conceded > 0 ? s.scored / s.conceded : s.scored > 0 ? 1e9 : 0),
  h2h_games_ratio: (s) => (s.gamesAgainst > 0 ? s.gamesFor / s.gamesAgainst : s.gamesFor > 0 ? 1e9 : 0), // F-T-1
  h2h_points_diff: (s) => s.rallyDiff,
  h2h_points_ratio: (s) => (s.rallyAgainst > 0 ? s.rallyFor / s.rallyAgainst : s.rallyFor > 0 ? 1e9 : 0),
};
const isBetween = (c: Criterion): c is keyof typeof BETWEEN => c in BETWEEN;

/**
 * Stage 8 · F8 · what the ladder needs beyond the matches: each team's fair-play
 * points (0 clean, less is worse — utils/fairPlay), and the order a draw of lots
 * put teams in when nothing else separates them (the organiser records it).
 */
export type RankExtra = {
  fairPlay?: Map<string, number>; lots?: string[];
  /**
   * Stage 11 · PB7 · best next-placed across groups of different sizes: the
   * group matches and the points template. With them, a team's results against
   * the teams placed below the smallest group's size are left out (the AFC /
   * UEFA way), so every candidate is compared on the same number of matches —
   * USA Pickleball: point difference isn't compared across pools of unequal size.
   */
  matches?: GMatch[]; pts?: PointsModel;
  /** P2C-12 (Dipak, 1 Dec 2026): the organiser's points added (+) or deducted (−) per team; the table's points only (never head to head). */
  adjust?: Map<string, number>;
  /** Stage 12 · CH1: each entry's rating, for the average rating of opponents (absent = unrated). */
  ratings?: Map<string, number>;
  /**
   * N-R7-338 (SIDE-C1b-1): each entry's seed. Teams still level after every
   * tie-break and any draw of lots are placed by seed (unseeded last), then by
   * team id, so a box (or group) nobody has played in yet reads in seed order.
   */
  seeds?: Map<string, number>;
  /**
   * BG-S1..S4 / BG-S6 (16 Dec 2026) · how FIDE C.07 (1 March 2026) reads a chess event's unplayed games (`fideExtraFor`):
   * a Swiss — its number of rounds (16.4.2's cap) and the entrants who withdrew (16.1.1: every round after a withdrawal is
   * a zero-point bye); direct encounter counts games played over the board only (6.1.1) and ranks a part-met group by 6.3 —
   * or pre-set pairings (a round robin, a league, groups: 15.2, a forfeit is a game like any other). Absent: as a Swiss
   * with no withdrawals, its rounds read off the games.
   */
  fide?: FideExtra;
};
export type FideExtra = { pairing: 'swiss'; rounds: number | null; withdrawn: string[] } | { pairing: 'preset' };
/** BG-S1..S4 · the FIDE reading for a chess event (null for another sport, or a knockout: no table to rank). */
export function fideExtraFor(o: { sportSlug?: string | null; format?: string | null; swissRounds?: number | null; withdrawn?: Iterable<string> | null }): FideExtra | null {
  if (o.sportSlug !== 'chess') return null;
  if (o.format === 'swiss') {
    const r = Number(o.swissRounds);
    return { pairing: 'swiss', rounds: Number.isInteger(r) && r > 0 ? r : null, withdrawn: [...(o.withdrawn ?? [])] };
  }
  if (o.format === 'round_robin' || o.format === 'league' || o.format === 'groups_knockout') return { pairing: 'preset' };
  return null;
}

type ChessCriterion = 'buchholz' | 'sonneborn_berger' | 'buchholz_cut1' | 'buchholz_median' | 'wins_black' | 'games_black' | 'progressive' | 'aro' | 'koya' | 'tpr';
const CHESS_CRITERIA = new Set<Criterion>(['buchholz', 'sonneborn_berger', 'buchholz_cut1', 'buchholz_median', 'wins_black', 'games_black', 'progressive', 'aro', 'koya', 'tpr']); // CH-3: tpr
const isChessCriterion = (c: Criterion): c is ChessCriterion => CHESS_CRITERIA.has(c);

// FF-L3-N1: net run rate (score_rate) is not here — it orders by the exact
// fractions (nrrRankKeys), never by a number read off a row, so no generic path
// can fall back to the rounded figure.
const GLOBAL_CRITERION: Record<Exclude<Criterion, 'head_to_head' | 'h2h_two' | 'fair_play' | 'points_diff_vs_next' | 'score_rate' | ChessCriterion | keyof typeof BETWEEN>, (s: TeamStat) => number> = {
  points: (s) => s.points,
  wins: (s) => s.won,
  score_diff: (s) => s.diff,
  score_scored: (s) => s.scored,
  // BUILD 4.2: scored ÷ conceded — volleyball's set ratio, table tennis's
  // game ratio. Nothing conceded reads as a very large ratio (or 0 with
  // nothing scored either), never a division by zero.
  score_ratio: (s) => (s.conceded > 0 ? s.scored / s.conceded : s.scored > 0 ? 1e9 : 0),
  // Badminton gap 10: BWF's points difference — rally points won minus lost.
  points_diff: (s) => s.rallyDiff,
  // Stage 14 · VB5: rally points won ÷ lost over every match (FIVB's "points ratio").
  points_ratio: (s) => (s.rallyAgainst > 0 ? s.rallyFor / s.rallyAgainst : s.rallyFor > 0 ? 1e9 : 0),
  // Stage 15 · BB5 · FIBA 3x3 D.1: wins as a share of games played; the capped points average.
  win_ratio: (s) => (s.played > 0 ? s.won / s.played : 0),
  avg_points_capped: (s) => (s.cappedGames > 0 ? s.cappedFor / s.cappedGames : 0),
  // Badminton 7.16: games difference over every rubber of a team tie.
  games_diff: (s) => s.gamesDiff,
  // Stage 9 · T4: tennis's games (the rally sports' points) won, and their
  // share of all played (the ATP's "games %"); and matches played (the ATP
  // Finals rank 2-1 above 2-0 — a withdrawal plays fewer).
  points_won: (s) => s.rallyFor,
  points_pct: (s) => (s.rallyFor + s.rallyAgainst > 0 ? s.rallyFor / (s.rallyFor + s.rallyAgainst) : 0),
  played: (s) => s.played,
};


/**
 * Stage 12 · CH1 · each player's rounds the FIDE way (C.07, 2026): every game
 * played (opponent, result, colour) and every unplayed round — the pairing's
 * bye (a win), a bye asked for (half / zero / full), absent (zero), a forfeit
 * won or lost. "Voluntary" unplayed rounds (VUR, 16.1.2) are the ones the player
 * chose or caused: a half- or zero-point bye asked for, absent, a forfeit lost
 * (BG-S1..S3: a full-point bye is not one — 16.2.1, with the pairing's bye).
 * Side B played Black. BG-S1 · FIDE 16.1.1: in a Swiss, every round after a
 * player withdrew is a zero-point bye (the rounds paired so far, up to the
 * Swiss's own number).
 * `kind`: 'game' | 'pab' (the pairing's bye, or a full-point bye) | 'req' (a half / zero bye asked for, absent, or
 * after a withdrawal) | 'fw' / 'fl' (a forfeit won / lost).
 */
type ChessRound = { round: number; opp: string | null; res: 'w' | 'd' | 'l'; played: boolean; vur: boolean; black: boolean; kind: 'game' | 'pab' | 'req' | 'fw' | 'fl' };
function chessLog(teamIds: string[], matches: GMatch[], fide?: FideExtra): Map<string, ChessRound[]> {
  const inSet = new Set(teamIds);
  const log = new Map<string, ChessRound[]>(teamIds.map((id) => [id, []]));
  let lastRound = 0;
  matches.forEach((m, i) => {
    const a = m.team_a_id; const b = m.team_b_id;
    const round = Number(m.round ?? i + 1) || i + 1;
    if (a) lastRound = Math.max(lastRound, round);
    if (a && !b && m.score_summary?.bye === true && m.status === 'completed' && inSet.has(a)) {
      const kind = m.score_summary?.bye_kind;
      const req = kind === 'half' || kind === 'zero';
      log.get(a)!.push({ round, opp: null, res: kind === 'half' ? 'd' : kind === 'zero' ? 'l' : 'w', played: false, vur: req, black: false, kind: req ? 'req' : 'pab' });
      return;
    }
    if (!a || !b || !inSet.has(a) || !inSet.has(b)) return;
    const terminal = m.status === 'completed' || m.status === 'abandoned';
    if (!terminal && !m.winner_team_id) return;
    if (m.status === 'abandoned' && !m.winner_team_id) return;
    const ra: 'w' | 'd' | 'l' = m.winner_team_id === a ? 'w' : m.winner_team_id === b ? 'l' : 'd';
    const rb: 'w' | 'd' | 'l' = ra === 'w' ? 'l' : ra === 'l' ? 'w' : 'd';
    const forfeit = isWalkover(m);
    const kindOf = (r: 'w' | 'd' | 'l'): ChessRound['kind'] => (!forfeit ? 'game' : r === 'l' ? 'fl' : 'fw');
    log.get(a)!.push({ round, opp: b, res: ra, played: !forfeit, vur: forfeit && ra === 'l', black: false, kind: kindOf(ra) });
    log.get(b)!.push({ round, opp: a, res: rb, played: !forfeit, vur: forfeit && rb === 'l', black: true, kind: kindOf(rb) });
  });
  if (fide?.pairing === 'swiss') {
    const upTo = fide.rounds != null ? Math.min(lastRound, fide.rounds) : lastRound;
    for (const id of fide.withdrawn) {
      const l = log.get(id); if (!l) continue;
      const after = l.reduce((x, r) => Math.max(x, r.round), 0);
      for (let r = after + 1; r <= upTo; r++) l.push({ round: r, opp: null, res: 'l', played: false, vur: true, black: false, kind: 'req' });
    }
  }
  for (const l of log.values()) l.sort((x, y) => x.round - y.round);
  return log;
}

/**
 * BG-S4 · FIDE C.07 art. 6 for a Swiss's tied players: ranked subsets, best first (a subset of 2+ is still level).
 * Games played over the board only (6.1.1); a pair that met more than once adds the average (6.1.2).
 */
function swissDirectEncounter(group: string[], matches: GMatch[], pts: PointsModel): string[][] {
  if (group.length < 2) return [group];
  const inSet = new Set(group);
  const met = new Map<string, number[]>(); // "a|b" → a's points in each game
  for (const m of matches) {
    const a = m.team_a_id; const b = m.team_b_id;
    if (!a || !b || !inSet.has(a) || !inSet.has(b) || isWalkover(m)) continue;
    if (m.status !== 'completed') continue;
    const ra = m.winner_team_id === a ? pts.win : m.winner_team_id === b ? pts.loss : pts.draw;
    const rb = m.winner_team_id === b ? pts.win : m.winner_team_id === a ? pts.loss : pts.draw;
    (met.get(`${a}|${b}`) ?? met.set(`${a}|${b}`, []).get(`${a}|${b}`)!).push(ra);
    (met.get(`${b}|${a}`) ?? met.set(`${b}|${a}`, []).get(`${b}|${a}`)!).push(rb);
  }
  const got = new Map(group.map((x) => [x, 0])); const missing = new Map(group.map((x) => [x, 0]));
  for (const a of group) for (const b of group) {
    if (a === b) continue;
    const g = met.get(`${a}|${b}`);
    if (g?.length) got.set(a, got.get(a)! + g.reduce((x, y) => x + y, 0) / g.length);
    else missing.set(a, missing.get(a)! + 1);
  }
  if (group.every((x) => missing.get(x) === 0)) {
    const vals = [...new Set(group.map((x) => got.get(x)!))].sort((x, y) => y - x);
    if (vals.length === 1) return [group];
    return vals.flatMap((v) => swissDirectEncounter(group.filter((x) => got.get(x) === v), matches, pts));
  }
  // Board audit D lead (17 Dec 2026, confirmed against C.07 6.3's text): the first is placed when sure to top the separate
  // standings whatever the missing games; "the same applies to the second rank … and so on" — on the SAME standings (the games
  // against the ones already placed count); only then is art. 6 reapplied to the participants still unranked.
  const placed: string[][] = [];
  let rest = group;
  for (;;) {
    const top = rest.find((a) => rest.every((b) => b === a || got.get(a)! > got.get(b)! + missing.get(b)! * pts.win));
    if (!top) break;
    placed.push([top]);
    rest = rest.filter((x) => x !== top);
  }
  if (!placed.length) return [group];
  return [...placed, ...(rest.length ? swissDirectEncounter(rest, matches, pts) : [])];
}

/** Map a configured tiebreaker_rules token to a known criterion (or null to ignore). */
function mapRule(token: string): Criterion | null {
  const t = String(token).toLowerCase().trim();
  if (t === 'points' || t === 'pts') return 'points';
  if (t === 'head_to_head' || t === 'h2h' || t === 'head2head' || t === 'headtohead') return 'head_to_head';
  if (t === 'h2h_two' || t === 'head_to_head_two' || t === 'h2h_if_two') return 'h2h_two'; // BD-12
  // SC-376: 'nrr' means the RATE, not the run difference. It used to map to
  // score_diff, which is why cricket ranked on `scored - conceded` while the
  // table displayed NRR.
  if (t === 'nrr' || t === 'run_rate' || t === 'net_run_rate' || t === 'netrunrate') return 'score_rate';
  if (t === 'score_diff' || t === 'score_difference' || t === 'goal_difference' || t === 'goal_diff' || t === 'gd') return 'score_diff';
  if (t === 'score_scored' || t === 'score_for' || t === 'goals_for' || t === 'gf' || t === 'runs_scored' || t === 'points_scored') return 'score_scored';
  if (t === 'wins' || t === 'won') return 'wins';
  // BUILD 4.2
  if (t === 'score_ratio' || t === 'set_ratio' || t === 'game_ratio' || t === 'goal_ratio') return 'score_ratio';
  if (t === 'buchholz' || t === 'bh') return 'buchholz';
  // Stage 12 · CH1 · FIDE C.07 codes too.
  if (t === 'buchholz_cut1' || t === 'bh_c1' || t === 'bh-c1' || t === 'buchholz_cut_1') return 'buchholz_cut1';
  if (t === 'buchholz_median' || t === 'bh_m1' || t === 'median_buchholz') return 'buchholz_median';
  if (t === 'wins_black' || t === 'bwg' || t === 'wins_with_black') return 'wins_black';
  if (t === 'games_black' || t === 'bpg' || t === 'games_with_black') return 'games_black';
  if (t === 'progressive' || t === 'ps' || t === 'progressive_score' || t === 'cumulative') return 'progressive';
  if (t === 'aro' || t === 'average_rating_opponents' || t === 'avg_opp_rating') return 'aro';
  if (t === 'koya' || t === 'ks' || t === 'koya_system') return 'koya';
  if (t === 'tpr' || t === 'performance' || t === 'performance_rating') return 'tpr'; // CH-3 B
  if (t === 'sonneborn_berger' || t === 'sb' || t === 'sonneborn-berger') return 'sonneborn_berger';
  if (t === 'points_diff' || t === 'point_difference' || t === 'rally_points_diff' || t === 'points_difference') return 'points_diff'; // badminton gap 10
  if (t === 'points_ratio' || t === 'point_ratio' || t === 'rally_points_ratio') return 'points_ratio'; // Stage 14 · VB5
  if (t === 'match_points') return 'points';
  if (t === 'win_ratio' || t === 'win_pct') return 'win_ratio'; // Stage 15 · BB5
  if (t === 'avg_points_capped' || t === 'points_average') return 'avg_points_capped'; // Stage 14 · VB5: the table's points, where the order puts them (FIVB: after matches won)
  if (t === 'games_diff' || t === 'games_difference' || t === 'game_difference') return 'games_diff'; // badminton 7.16
  if (t === 'fair_play' || t === 'fairplay' || t === 'fair_play_points' || t === 'discipline') return 'fair_play'; // Stage 8 · F8
  // Stage 9 · T4.
  if (t === 'points_won' || t === 'games_won' || t === 'total_games' || t === 'rally_points_won') return 'points_won';
  if (t === 'points_pct' || t === 'games_pct' || t === 'game_percentage' || t === 'points_percentage') return 'points_pct';
  if (t === 'played' || t === 'matches_played') return 'played';
  // Stage 10 · TT4.
  if (t === 'h2h_score_diff' || t === 'h2h_goal_difference') return 'h2h_score_diff';
  if (t === 'h2h_score_scored' || t === 'h2h_goals_for') return 'h2h_score_scored';
  if (t === 'h2h_score_ratio' || t === 'h2h_game_ratio' || t === 'h2h_set_ratio') return 'h2h_score_ratio';
  if (t === 'h2h_points_diff') return 'h2h_points_diff';
  if (t === 'h2h_points_ratio') return 'h2h_points_ratio';
  if (t === 'h2h_games_ratio') return 'h2h_games_ratio'; // F-T-1
  if (t === 'points_diff_vs_next' || t === 'point_difference_vs_next') return 'points_diff_vs_next'; // Stage 11 follow-up
  return null; // 'team_id' and unknowns handled by the terminator
}

// SC-376: NRR sits ahead of raw score difference. It is a no-op for every sport
// that records no overs (score_rate is 0 across the tie → no separation → the
// ladder falls through to score_diff), so this changes cricket only.
const DEFAULT_TIEBREAKS: Criterion[] = ['head_to_head', 'score_rate', 'score_diff', 'score_scored'];

/** Full ordering: points primary, then configured/default tiebreaks (deduped). team_id is the terminator, applied in rankTeams. */
export function buildOrder(tiebreakerRules?: any[]): Criterion[] {
  const configured = Array.isArray(tiebreakerRules)
    ? (tiebreakerRules.map((x) => mapRule(x)).filter(Boolean) as Criterion[])
    : [];
  const tiebreaks = configured.length ? configured : DEFAULT_TIEBREAKS;
  // Stage 14 · VB5: points come first unless the order places them itself (FIVB: matches won, then match points).
  // F160: an order that starts with matches won (FIVB's, as saved by the 'FIVB (wins, set ratio)'
  // preset before it listed match points) keeps wins on top: points come straight after them.
  // N-R7-301 (SIDE-B6b-1): not an order that ranks on goal difference (hockey's FIH: points, then wins).
  const lead = (tiebreaks[0] === 'wins' && !tiebreaks.includes('score_diff')) || tiebreaks[0] === 'win_ratio' ? 1 : 0;
  const order: Criterion[] = tiebreaks.includes('points') ? [...tiebreaks] : [...tiebreaks.slice(0, lead), 'points', ...tiebreaks.slice(lead)];
  return order.filter((v, i) => order.indexOf(v) === i);
}

/**
 * Rank teamIds best-first using the ladder. team_id lexicographic order is the
 * final deterministic terminator so a group can never strand on a tie.
 */
/**
 * P2C-12 (Dipak, 1 Dec 2026) · the organiser's points adjustments on a table: a copy of `stats` with each team's
 * points moved by its adjustment (the original map is left alone, so a caller's figures are never adjusted twice).
 */
export function withPointsAdjust(stats: Map<string, TeamStat>, adjust?: Map<string, number> | null): Map<string, TeamStat> {
  if (!adjust || adjust.size === 0) return stats;
  const out = new Map<string, TeamStat>();
  for (const [id, st] of stats) { const d = adjust.get(id); out.set(id, d ? { ...st, points: st.points + d } : st); }
  return out;
}

export function rankTeams(
  teamIds: string[], matches: GMatch[], tiebreakerRules?: any[], pts: PointsModel = DEFAULT_POINTS, extra: RankExtra = {},
): string[] {
  return rankTeamsDetailed(teamIds, matches, tiebreakerRules, pts, extra).order;
}

/**
 * Stage 8 · F8 · the ladder, and the teams still level after every tie-break
 * that no draw of lots has ordered yet (each cluster, best first). Those are
 * placed by a draw of lots the organiser records (`extra.lots`); until then by
 * team id, and the table says they're level.
 */
export function rankTeamsDetailed(
  teamIds: string[], matches: GMatch[], tiebreakerRules?: any[], pts: PointsModel = DEFAULT_POINTS, extra: RankExtra = {},
): {
  order: string[]; level: string[][]; byLot: string[][]; tiebreaks: Map<string, Array<{ key: string; value: number }>>;
  /**
   * FF-L3-N4: teams next to each other in the table that SHOW the same net run
   * rate (3 decimals) but were put in order by the exact rate — each run in table
   * order, best first — so the table can say why one sits above the other.
   */
  byExactNrr: string[][];
} {
  const levelClusters: string[][] = [];
  const lotClusters: string[][] = [];
  const exactNrrRuns: string[][] = [];
  const lotIndex = new Map((extra.lots ?? []).map((id, i) => [id, i]));
  const order = buildOrder(tiebreakerRules);
  const globalStats = withPointsAdjust(computeStats(teamIds, matches, undefined, pts), extra.adjust); // P2C-12
  let chess: ReturnType<typeof chessLog> | null = null; // Stage 12 · CH1

  // Stage 11 follow-up · USA Pickleball 15.B.4: the other teams' places on the
  // steps before "point difference against the next-placed team", worked out once.
  let provisional: string[] | null = null;
  const provisionalOrder = (): string[] => {
    if (!provisional) {
      const list = Array.isArray(tiebreakerRules) ? tiebreakerRules : [];
      const at = list.findIndex((x) => mapRule(x) === 'points_diff_vs_next');
      provisional = rankTeamsDetailed(teamIds, matches, at > 0 ? list.slice(0, at) : ['points'], pts, { ...extra, lots: [] }).order;
    }
    return provisional;
  };

  function keyMapFor(crit: Criterion, ids: string[]): Map<string, number> {
    // Stage 11 follow-up · USA Pickleball 15.B.4: each tied team's point difference
    // in its matches against the highest-placed team outside the tie; still level,
    // against the next one down, and so on. (Game difference in tennis; goal or
    // run difference for a sport without points.)
    if (crit === 'points_diff_vs_next') {
      const tied = new Set(ids);
      for (const other of provisionalOrder().filter((id) => !tied.has(id))) {
        const m = new Map(ids.map((id) => {
          const st = computeStats([id, other], matches, new Set([id, other]), pts).get(id)!;
          return [id, st.rallyFor + st.rallyAgainst > 0 ? st.rallyDiff : st.diff] as [string, number];
        }));
        if (new Set(m.values()).size > 1) return m;
      }
      return new Map(ids.map((id) => [id, 0]));
    }
    // BD-12 (Dipak, 3 Dec 2026: A) · BWF GCR 16.2.2 / 16.2.3.1 / 16.2.4.1: the match between them decides two level;
    // three or more aren't separated here (the steps after it go first; a pair they leave comes back to it).
    if (crit === 'h2h_two' && ids.length !== 2) return new Map(ids.map((id) => [id, 0]));
    // BG-S4 · FIDE C.07 art. 6 in a chess Swiss: only games played over the board count (6.1.1: a forfeit is out),
    // two who met twice add their average (6.1.2); all met → the mini-table ranks them, a still-level subset again
    // (6.2); not all met → only a player sure to top it whatever the missing games bring is placed, then the next (6.3).
    if (crit === 'head_to_head' && extra.fide?.pairing === 'swiss') {
      const groups = swissDirectEncounter(ids, matches, pts);
      return new Map(groups.flatMap((g, i) => g.map((id) => [id, -i] as [string, number])));
    }
    if (crit === 'head_to_head' || crit === 'h2h_two') {
      const h2h = computeStats(ids, matches, new Set(ids), pts);
      return new Map(ids.map((id) => [id, h2h.get(id)?.points ?? 0]));
    }
    // Stage 10 · TT4: the same mini-table, read for games / goals / points.
    if (isBetween(crit)) {
      const h2h = computeStats(ids, matches, new Set(ids), pts);
      const fn = BETWEEN[crit];
      return new Map(ids.map((id) => [id, h2h.get(id) ? fn(h2h.get(id)!) : 0]));
    }
    // BUILD 4.2 · Buchholz: the sum of the opponents' points. Sonneborn-Berger:
    // the points of the opponents beaten, plus half those drawn with.
    // Stage 8 · F8: fair-play points (higher is better: 0 is a clean record).
    if (crit === 'fair_play') return new Map(ids.map((id) => [id, extra.fairPlay?.get(id) ?? 0]));
    // Stage 12 · CH1 · FIDE C.07 (1 March 2026), art. 16 (a Swiss's unplayed rounds), as BG-S1..S3 put it right:
    //  · an opponent's score (16.3): every unplayed round counts as awarded, except a requested bye followed only by
    //    voluntary unplayed rounds (or in the last round), which counts as a draw (16.3.2) — a forfeit loss is never
    //    turned into a draw (16.2.4, whenever it falls), and a round after a withdrawal is such a bye (16.1.1);
    //  · a player's own unplayed rounds (16.4): a game against a dummy whose score is the player's own, capped at the
    //    scheduled opponent's adjusted score for a forfeit (16.4.1), at a draw's points × the rounds otherwise (16.4.2);
    //  · Cut-1 and Median cut a voluntary unplayed round's contribution first (16.5).
    // BG-S6 · with pre-set pairings (a round robin) a forfeit is a game like any other (15.2), rating tie-breaks and
    // the own-record ones (wins with Black…) apart.
    if (isChessCriterion(crit)) {
      chess = chess ?? chessLog(teamIds, matches, extra.fide);
      const preset = extra.fide?.pairing === 'preset';
      const rounds = (extra.fide?.pairing === 'swiss' ? extra.fide.rounds : null)
        ?? Math.max(0, ...[...chess.values()].flatMap((l) => l.map((r) => r.round)));
      const ptsOf = (id: string) => globalStats.get(id)?.points ?? 0;
      const lastRound = Math.max(0, ...[...chess.values()].flatMap((l) => l.map((r) => r.round)));
      // games left with no result, where the points template doesn't already count them as played (Koya's maximum)
      // Board audit round 2 (closing note on BA8): and a game called off (cancelled — a player withdrew mid-round-robin):
      // FIDE's maximum counts every round the player had to play, so a cancelled game is never left out of it.
      const noResultUncounted = new Map<string, number>();
      for (const m of matches) {
        if (!m.team_a_id || !m.team_b_id || m.winner_team_id) continue;
        const uncounted = m.status === 'cancelled' || (m.status === 'abandoned' && pts.noResult == null);
        if (!uncounted) continue;
        for (const x of [m.team_a_id, m.team_b_id]) noResultUncounted.set(x, (noResultUncounted.get(x) ?? 0) + 1);
      }
      const resPts = (r: 'w' | 'd' | 'l') => (r === 'w' ? pts.win : r === 'd' ? pts.draw : pts.loss);
      const asGame = (r: ChessRound) => r.played || (preset && (r.kind === 'fw' || r.kind === 'fl'));
      const adjusted = (id: string) => {
        const rs = chess!.get(id) ?? [];
        let score = ptsOf(id);
        for (let k = 0; k < rs.length; k++) {
          if (rs[k]!.kind === 'req' && rs.slice(k + 1).every((y) => y.vur)) score += pts.draw - resPts(rs[k]!.res);
        }
        return score;
      };
      /** What one round adds: the opponent's adjusted score, or the dummy's (16.4). */
      const opponentValue = (r: ChessRound, own: number) => {
        if (asGame(r)) return adjusted(r.opp!);
        const cap = (r.kind === 'fw' || r.kind === 'fl') && r.opp ? adjusted(r.opp) : pts.draw * rounds;
        return Math.min(own, cap);
      };
      /** Cut the least significant value — a voluntary unplayed round's first (16.5.1). */
      const cutLeast = (parts: Array<{ v: number; vur: boolean }>) => {
        const pool = parts.some((x) => x.vur) ? parts.filter((x) => x.vur) : parts;
        const drop = Math.min(...pool.map((x) => x.v));
        const at = parts.findIndex((x) => pool.includes(x) && x.v === drop);
        return parts.filter((_, i) => i !== at);
      };
      const valueOf = (id: string): number => {
        const rs = chess!.get(id) ?? [];
        const own = ptsOf(id);
        const winPts = pts.win || 1;
        switch (crit) {
          case 'wins_black': return rs.filter((r) => r.played && r.black && r.res === 'w').length;
          case 'games_black': return rs.filter((r) => r.played && r.black).length;
          // Board audit D lead (17 Dec 2026, confirmed): the score after EVERY round, a round with no row of the player's too
          // (a round robin's odd-field rest round) — FIDE C.07's progressive score is the sum of the cumulative scores after each round.
          case 'progressive': { let sum = 0; for (let k = 1; k <= lastRound; k++) sum += rs.filter((r) => r.round <= k).reduce((x, r) => x + resPts(r.res), 0); return sum; }
          case 'aro': {
            const rated = rs.filter((r) => r.played && r.opp && extra.ratings?.has(r.opp)).map((r) => extra.ratings!.get(r.opp!)!);
            return rated.length ? Math.round(rated.reduce((x, y) => x + y, 0) / rated.length) : 0;
          }
          // CH-3 B · FIDE C.07: ARO + dp over the games played over the board against rated opponents (1 / ½ / 0).
          case 'tpr': return tournamentPerformance(rs.filter((r) => r.played && r.opp && extra.ratings?.has(r.opp))
            .map((r) => ({ rating: extra.ratings!.get(r.opp!)!, score: r.res === 'w' ? 1 : r.res === 'd' ? 0.5 : 0 })));
          // Board audit D lead (17 Dec 2026, confirmed): the 50 % line is of the opponent's MAXIMUM possible score (FIDE C.07
          // Koya) — a game of theirs left with no result (a double forfeit) still counts in it, as the games they had to play.
          case 'koya': return rs.filter((r) => asGame(r) && r.opp && ptsOf(r.opp) * 2 >= ((globalStats.get(r.opp)?.played ?? 0) + (noResultUncounted.get(r.opp) ?? 0)) * winPts).reduce((sum, r) => sum + resPts(r.res), 0);
          case 'sonneborn_berger': return rs.reduce((sum, r) => sum + (resPts(r.res) / winPts) * opponentValue(r, own), 0);
          default: {
            const parts = rs.map((r) => ({ v: opponentValue(r, own), vur: !asGame(r) && r.vur }));
            if (crit === 'buchholz') return parts.reduce((x, y) => x + y.v, 0);
            if (crit === 'buchholz_cut1') {
              if (!parts.length) return 0;
              return cutLeast(parts).reduce((x, y) => x + y.v, 0);
            }
            // Median-1: the least (16.5) and then the most significant value out.
            if (parts.length < 3) return parts.reduce((x, y) => x + y.v, 0);
            const vs = cutLeast(parts).map((x) => x.v).sort((x, y) => x - y);
            return vs.slice(0, -1).reduce((x, y) => x + y, 0);
          }
        }
      };
      return new Map(ids.map((id) => [id, valueOf(id)]));
    }
    // FF-NRR: net run rate by the exact fractions, not the rounded figure.
    if (crit === 'score_rate') return nrrRankKeys(ids, (id) => globalStats.get(id));
    const fn = GLOBAL_CRITERION[crit];
    return new Map(ids.map((id) => [id, fn(globalStats.get(id)!)]));
  }

  function rec(ids: string[], level: number): string[] {
    if (ids.length <= 1) return ids;
    if (level >= order.length) {
      // Stage 8 · F8: a draw of lots the organiser recorded, then the team id.
      if (!ids.every((id) => lotIndex.has(id))) levelClusters.push(ids.slice().sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
      const seedOf = (id: string) => extra.seeds?.get(id) ?? Infinity; // N-R7-338: seed before team id
      const placed = ids.slice().sort((x, y) => (lotIndex.get(x) ?? Infinity) - (lotIndex.get(y) ?? Infinity) || (seedOf(x) === seedOf(y) ? 0 : seedOf(x) < seedOf(y) ? -1 : 1) || (x < y ? -1 : x > y ? 1 : 0));
      if (ids.every((id) => lotIndex.has(id))) lotClusters.push(placed); // ordered by the draw, shown as such
      return placed; // team_id terminator
    }
    const keys = keyMapFor(order[level]!, ids); // guarded by the length check above
    const sorted = ids.slice().sort((x, y) => keys.get(y)! - keys.get(x)!);
    // cluster consecutive equal keys
    const clusters: string[][] = [];
    for (const id of sorted) {
      const last = clusters[clusters.length - 1];
      if (last && keys.get(last[0]!)! === keys.get(id)!) last.push(id); // a cluster is never empty
      else clusters.push([id]);
    }
    if (clusters.length === 1) return rec(ids, level + 1); // no separation → next criterion
    // FF-L3-N4: neighbouring groups split by the exact net run rate that show the same 3 decimals.
    if (order[level] === 'score_rate') {
      const shown = (cl: string[]) => globalStats.get(cl[0]!)?.nrr ?? null; // one exact rate per cluster
      let run: string[][] = [clusters[0]!];
      const close = () => { if (run.length > 1) exactNrrRuns.push(run.flat()); };
      for (const cl of clusters.slice(1)) {
        const prev = shown(run[run.length - 1]!);
        if (prev != null && shown(cl) === prev) run.push(cl);
        else { close(); run = [cl]; }
      }
      close();
    }
    // separated → re-rank each still-tied cluster from the top (H2H recomputed on
    // the smaller set). Terminates: every cluster is strictly smaller than ids.
    const out: string[] = [];
    for (const cl of clusters) out.push(...(cl.length === 1 ? cl : rec(cl, 0)));
    return out;
  }

  const ordered = rec(teamIds, 0);
  // Report the level clusters in table order.
  const pos = new Map(ordered.map((id, i) => [id, i]));
  levelClusters.sort((a, b) => (pos.get(a[0]!) ?? 0) - (pos.get(b[0]!) ?? 0));
  for (const cl of levelClusters) cl.sort((a, b) => (pos.get(a) ?? 0) - (pos.get(b) ?? 0));
  lotClusters.sort((a, b) => (pos.get(a[0]!) ?? 0) - (pos.get(b[0]!) ?? 0));
  for (const r of exactNrrRuns) r.sort((a, b) => (pos.get(a) ?? 0) - (pos.get(b) ?? 0));
  exactNrrRuns.sort((a, b) => (pos.get(a[0]!) ?? 0) - (pos.get(b[0]!) ?? 0));
  // N-R7-147 (SP-CHS-F02): each entry's value on every chess tie-break of the order
  // (Buchholz Cut-1, Buchholz, Sonneborn-Berger…), worked out over the whole field as
  // the ranking reads them, so the table can show why a player is above another.
  const tiebreaks = new Map<string, Array<{ key: string; value: number }>>();
  const chessSteps = order.filter(isChessCriterion);
  if (chessSteps.length) {
    const maps = chessSteps.map((c) => [c, keyMapFor(c, teamIds)] as const);
    for (const id of teamIds) tiebreaks.set(id, maps.map(([c, m]) => ({ key: c, value: Math.round((m.get(id) ?? 0) * 100) / 100 })));
  }
  return { order: ordered, level: levelClusters, byLot: lotClusters, tiebreaks, byExactNrr: exactNrrRuns };
}

// ── BUILD 4.5 · best next-placed teams across groups ─────────────────────────

/** Round up to a power of two (a knockout's size). */
function pow2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/**
 * How many places in a groups → knockout bracket the direct qualifiers leave
 * empty (byes): the bracket holds nextPow2(groups × qualifiers + seeds straight
 * through), and a group smaller than the qualifier count sends fewer.
 * E64 decisions D-22 (G2-001, Dipak 30 Nov 2026): the seeds who skip the groups
 * count — they make the bracket bigger (groupsKnockoutSize) and take places in
 * it; leaving them out said "no open places" while byes were left.
 */
export function openKnockoutPlaces(groupSizes: number[], qualifiersPerGroup: number, directSeeds = 0): number {
  const direct = groupSizes.reduce((n, size) => n + Math.min(size, qualifiersPerGroup), 0);
  const seeds = Math.max(0, directSeeds);
  return Math.max(0, pow2(groupSizes.length * qualifiersPerGroup + seeds) - direct - seeds);
}

/**
 * BUILD 4.5 · the best teams finishing in `place` (0-based: 2 = third) across
 * the groups, best first, up to `count`. Groups can differ in size, so they're
 * compared per game played — points, then difference, then scored — and the
 * team id settles a dead heat. `rankedGroups` is each group's order.
 */
/**
 * N-R7-S112 (SPP1-CHS-082) · why the best next-placed teams are in that order, for
 * the screen: the tie-breaks left out between groups (head-to-head and the chess
 * scores compare teams that met), and at the cut — the last team in and the first
 * one out — the criterion that split them ('lots' a draw of lots, 'order' neither).
 */
/** FF-L3-N4: `cut.exact_nrr` — split on net run rate while both show the same 3 decimals (the exact rate decided). */
export type BestPlacedWhy = { skipped?: string[]; cut?: { in: string; out: string; by: string; exact_nrr?: true } | null };

export function bestPlacedAcrossGroups(
  rankedGroups: string[][], place: number, count: number, stats: Map<string, TeamStat>,
  /** Stage 8: the tournament's tie-break order (as rankTeams), and fair play / lots. */
  tiebreakerRules?: any[], extra: RankExtra = {}, why?: BestPlacedWhy,
): string[] {
  if (count <= 0) return [];
  // Stage 11 · PB7: groups of different sizes — each candidate's results against
  // teams placed below the smallest group's size don't count.
  const sizes = rankedGroups.map((g) => g.length).filter((n) => n > place); // the groups that have a team in this place
  const smallest = sizes.length ? Math.min(...sizes) : 0;
  const placeOf = new Map<string, number>();
  for (const g of rankedGroups) g.forEach((id, i) => placeOf.set(id, i));
  // P2C-23 (Dipak, 1 Dec 2026): results against a team that isn't in the groups' order — a withdrawn team whose
  // results were kept — are left out for every group's candidates (a walkover win would flatter that group's team).
  const outside = (id: string | null | undefined) => !!id && !placeOf.has(id);
  if (extra.matches && (sizes.some((n) => n !== smallest) || extra.matches.some((m) => outside(m.team_a_id) || outside(m.team_b_id)))) {
    const counted = extra.matches.filter((m) => {
      const a = m.team_a_id; const b = m.team_b_id;
      return !!a && !!b && (placeOf.get(a) ?? 0) < smallest && (placeOf.get(b) ?? 0) < smallest; // a team outside the order has no row in computeStats below, so its matches don't count
    });
    stats = computeStats(rankedGroups.flat(), counted, undefined, extra.pts ?? DEFAULT_POINTS);
  }
  stats = withPointsAdjust(stats, extra.adjust); // P2C-12
  const per = (id: string, f: (s: TeamStat) => number) => {
    const s = stats.get(id);
    return s && s.played > 0 ? f(s) / s.played : 0;
  };
  // Stage 8: the same order as the tables, per game played (groups can differ in
  // size); head-to-head and the chess scores can't compare teams that never met,
  // so they're left out (run rate can: N-SPP2-1). Then fair play, a draw of lots, the team id.
  // N-SPP2-1: with no order set, the tables' own default — for cricket that has net run rate.
  const order = buildOrder(tiebreakerRules);
  const lotIndex = new Map((extra.lots ?? []).map((id, i) => [id, i]));
  const pool = rankedGroups.map((g) => g[place]).filter((id): id is string => !!id);
  // FF-NRR: the candidates' places in exact-NRR order (a team with none: null, as before).
  let rateKeys: Map<string, number> | null = null;
  const value = (id: string, c: Criterion): number | null => {
    if (c === 'fair_play') return extra.fairPlay?.get(id) ?? 0;
    // N-SPP2-1: net run rate is each team's own figure over all its games — it compares teams that
    // never met (it was left out, so cricket fell to raw run difference). Not for a sport without it.
    if (c === 'score_rate') {
      rateKeys = rateKeys ?? nrrRankKeys(pool, (pid) => stats.get(pid));
      const k = rateKeys.get(id);
      return k == null || k < 0 ? null : k;
    }
    if (c === 'head_to_head' || c === 'h2h_two' || isChessCriterion(c) || isBetween(c) || c === 'points_diff_vs_next') return null; // TT4: teams from different groups never met · CH1: nor the chess ones
    if (c === 'score_ratio') return GLOBAL_CRITERION.score_ratio(stats.get(id) ?? ({} as TeamStat));
    if (c === 'points_ratio') return GLOBAL_CRITERION.points_ratio(stats.get(id) ?? ({ rallyFor: 0, rallyAgainst: 0 } as TeamStat)); // Stage 14 · VB5: a ratio is already per game
    if (c === 'win_ratio' || c === 'avg_points_capped') return GLOBAL_CRITERION[c](stats.get(id) ?? ({} as TeamStat)); // Stage 15 · BB5: already per game
    // Stage 9 · T4: a share is already per game; matches played can't compare groups of different sizes.
    if (c === 'points_pct') return GLOBAL_CRITERION.points_pct(stats.get(id) ?? ({ rallyFor: 0, rallyAgainst: 0 } as TeamStat));
    if (c === 'played') return null;
    return per(id, GLOBAL_CRITERION[c]);
  };
  const sorted = pool.slice().sort((x, y) => {
    for (const c of order) {
      const vx = value(x, c); const vy = value(y, c);
      if (vx == null || vy == null) continue;
      if (vy !== vx) return vy - vx;
    }
    return (lotIndex.get(x) ?? Infinity) - (lotIndex.get(y) ?? Infinity) || (x < y ? -1 : x > y ? 1 : 0);
  });
  if (why) {
    const top = sorted[0];
    // N-R7-204 (SPP1-CRM-161): run rate is never left out for 'never met' — it is null only where a sport has none.
    why.skipped = top ? order.filter((c) => c !== 'score_rate' && value(top, c) == null) : [];
    const a = sorted[count - 1]; const b = sorted[count];
    const by = a && b ? order.find((c) => { const va = value(a, c); const vb = value(b, c); return va != null && vb != null && va !== vb; })
      ?? ((lotIndex.get(a) ?? Infinity) !== (lotIndex.get(b) ?? Infinity) ? 'lots' : 'order') : null;
    const shownLevel = by === 'score_rate' && stats.get(a!)?.nrr != null && stats.get(a!)?.nrr === stats.get(b!)?.nrr;
    why.cut = a && b && by ? { in: a, out: b, by, ...(shownLevel ? { exact_nrr: true as const } : {}) } : null;
  }
  return sorted.slice(0, count);
}

/**
 * Stage 8 · how many best next-placed teams go through: the organiser's number
 * (no more than the groups that have a team in that place), else — with "best
 * next-placed" on — as many as fill the knockout's byes (BUILD 4.5), else none.
 */
export function bestNextCount(s: { bestThirds?: boolean; bestNext?: number }, groupSizes: number[], qualifiersPerGroup: number, directSeeds = 0): number {
  const eligible = groupSizes.filter((n) => n > qualifiersPerGroup).length;
  if (s.bestNext != null) return Math.max(0, Math.min(s.bestNext, eligible));
  if (s.bestThirds) return openKnockoutPlaces(groupSizes, qualifiersPerGroup, directSeeds); // D-22: with the seeds straight through
  return 0;
}

/** Stage 8 · the knockout's size for groups → knockout: every direct qualifier plus the best next-placed. */
export function groupsKnockoutSize(groups: number, qualifiersPerGroup: number, bestNext: number | null | undefined, directSeeds = 0): number {
  // Stage 10 · TT2: and the seeds who go straight into the knockout.
  return pow2(groups * qualifiersPerGroup + Math.max(0, Math.min(bestNext ?? 0, groups)) + Math.max(0, directSeeds));
}
