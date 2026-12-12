/**
 * BUILD 3.21 · a walkover's score. A football walkover goes down as 3–0 or 5–0
 * (the match's rules), so it counts in goal difference like the turf cups say;
 * other sports keep a walkover scoreless unless their tournament says (4.8).
 * Written by all three walkover paths: completeMatch (walkover: true),
 * abandonMatch (a knockout forfeit) and a team's withdrawal.
 *
 * BUILD 4.8 · a tournament's `settings.walkoverScore` wins: a number of goals /
 * points for the winner (football, hockey, basketball 20–0), or "straight" —
 * the games / sets a win takes in the fixture's length (3–0 in a best of 5,
 * 2–0 in a best of 3) and 1–0 in chess.
 */
import { setConfigOf, tieSpecOf, walkoverGoalsOf, type MatchRules } from './matchRules';
import { pbForfeitGames, pbRetirementGames, type PbGameRules } from './pickleballCore';
import { tieNeed } from './tieCore';
import { bestOfFor, lengthKey, winsNeeded } from './matchLength';

export function walkoverScoreFor(sport: string | null | undefined, rules: MatchRules, tournamentSettings?: unknown): number | null {
  const set = tournamentSettings && typeof tournamentSettings === 'object' ? (tournamentSettings as { walkoverScore?: unknown }).walkoverScore : undefined;
  // N-R7-143 (OBS-C2-1): a chess tournament without the setting (made through the API, or older)
  // takes the sport's default, a straight win (1–0, as the create form fills in): a chess
  // forfeit is always 1–0; it went down with no score ('– – –').
  const w = set == null && lengthKey(sport) === 'chess' ? 'straight' : set;
  if (typeof w === 'number' && w > 0) return w;
  if (w === 'straight') {
    // N-SPP1-TTN-1: a team tie (or a best-of series) is scored in matches — its walkover is the
    // matches the tie needs (Swaythling 5–0), not the games one match needs (3–0).
    const spec = tieSpecOf(sport, rules);
    if (spec) return tieNeed(spec);
    if (lengthKey(sport) === 'chess') return 1;
    const bo = rules.bestOf ?? bestOfFor(sport, null);
    // Q53 (Dipak, 21 Nov 2026: A) · N-R7-S36: where every set is played, the full straight win is all of
    // them (volleyball 5–0, as a played straight win there) — 3–0 let a no-show off lightly on set difference.
    if (bo != null) return rules.allGames ? bo : winsNeeded(bo);
  }
  return walkoverGoalsOf(sport, rules);
}

/**
 * Q29 (Dipak, 21 Nov 2026: A) · N-R3C2-7: an AWARDED match with no score typed takes the sport's
 * official forfeit score — the tournament's walkover score first (walkoverScoreFor), else the
 * rulebook's: football 3–0 (its rules), hockey 5–0 (FIH), basketball 20–0 (FIBA Art. 20),
 * volleyball straight sets at 25–0 (FIVB 6.4), chess 1–0 (FIDE), pickleball every game at its target to 0
 * (USA Pickleball 2026 Rule 22.K: 11–0, 11–0 — PB-7). Cricket, tennis, badminton, table tennis and carrom
 * have no official forfeit score: null, the organiser types one.
 * Returned as the settings withWalkoverScore reads.
 */
const OFFICIAL_FORFEIT: Record<string, number | 'straight'> = { hockey: 5, basketball: 20, volleyball: 'straight', pickleball: 'straight' }; // PB-7: USA Pickleball 2026 Rule 22.K

export function awardForfeitSettings(sport: string | null | undefined, rules: MatchRules, tournamentSettings?: unknown): Record<string, unknown> | null {
  const base = tournamentSettings && typeof tournamentSettings === 'object' ? (tournamentSettings as Record<string, unknown>) : {};
  if (walkoverScoreFor(sport, rules, tournamentSettings) != null) return base;
  const official = OFFICIAL_FORFEIT[lengthKey(sport)];
  if (official == null) return null;
  const set = { ...base, walkoverScore: official };
  return walkoverScoreFor(sport, rules, set) != null ? set : null;
}

/** Q29: the forfeit score an award takes with no score typed (5 for hockey's 5–0), or null: ask for one. */
export function awardForfeitScore(sport: string | null | undefined, rules: MatchRules, tournamentSettings?: unknown): number | null {
  const set = awardForfeitSettings(sport, rules, tournamentSettings);
  return set ? walkoverScoreFor(sport, rules, set) : null;
}

/**
 * N-R7-S137 (SP-HOC-044): a walkover in a sport and tournament with no walkover score (hockey
 * without settings.walkoverScore) has no score — the abandoned match's live score in its
 * score_summary is stale (a semi abandoned at 1–0 and given to the side behind). As the app's
 * walkoverScoreless (N-R7-321).
 */
export function walkoverScoreless(decidedBy: string | null | undefined, sport: string | null | undefined, rules: MatchRules, tournamentSettings?: unknown): boolean {
  return decidedBy === 'walkover' && walkoverScoreFor(sport, rules, tournamentSettings) == null;
}

export function withWalkoverScore(
  sport: string | null | undefined,
  rules: MatchRules,
  summary: Record<string, any> | null | undefined,
  winnerSide: 'A' | 'B' | null | undefined,
  tournamentSettings?: unknown,
): Record<string, any> {
  const ss = { ...(summary ?? {}) };
  const goals = walkoverScoreFor(sport, rules, tournamentSettings);
  if (goals == null || !winnerSide) return ss;
  const loser = winnerSide === 'A' ? 'B' : 'A';
  // N-R7-S151 (SIDE-X1b-1): the score it stopped at is kept, so a walkover taken back
  // (an abandoned knockout replayed or its result standing) carries on from it.
  if (!ss.walkover_played) ss.walkover_played = { A: ss.A ?? null, B: ss.B ?? null };
  ss[winnerSide] = { ...(ss[winnerSide] ?? {}), score: goals };
  ss[loser] = { ...(ss[loser] ?? {}), score: 0 };
  ss.walkover_score = { [winnerSide]: goals, [loser]: 0 };
  // N-Q070 (launch test plan): a volleyball walkover in straight sets is each set to nil (FIVB: 25–0;
  // the beach 21–0, as VOLLEYBALL_FOR_DIPAK.md), so it counts in the points ratio like a played match.
  const straight = !!tournamentSettings && typeof tournamentSettings === 'object' && (tournamentSettings as { walkoverScore?: unknown }).walkoverScore === 'straight';
  // PB-7 (pickleball, 5 Dec 2026): USA Pickleball 2026 Rule 22.K — a forfeited match is every game at its target to 0 (11–0, 11–0).
  // AS-9 A (carrom, Dipak 12 Dec 2026): a carrom walkover in straight games is each game at the tournament's target to 0 (25–0, 25–0;
  // the junior game 21–0) — board carrom only: point carrom's games have no target (its walkover is the games alone).
  const carromBoards = lengthKey(sport) === 'carrom' && rules.carromMode !== 'points';
  if (straight && (lengthKey(sport) === 'volleyball' || lengthKey(sport) === 'pickleball' || carromBoards) && !tieSpecOf(sport, rules)) {
    const to = rules.target ?? (lengthKey(sport) === 'pickleball' ? 11 : 25);
    ss[winnerSide] = { ...ss[winnerSide], sets: Array.from({ length: goals }, () => to) };
    ss[loser] = { ...ss[loser], sets: Array.from({ length: goals }, () => 0) };
    ss.walkover_sets = true;
  }
  return ss;
}

/**
 * Q52 + Q65 (Dipak, 21 Nov 2026: A / B) · N-R7-S35: a volleyball team that retires (can't go on) is
 * INCOMPLETE the FIVB way (6.4.3): the other side is given the sets it needs to win, the retiring
 * side keeps the sets it won — a retirement at 2 sets all reads 3–2, so a league's set-score points
 * give 2 and 1 (it went 3–0 / 0 points as if straight). An every-set-played match gives the winner
 * every set left. The rallies stay as played. Not a team tie or series (their games are their own).
 */
export function withRetirementSets(
  sport: string | null | undefined,
  rules: MatchRules,
  summary: Record<string, any>,
  winnerSide: 'A' | 'B',
): Record<string, any> {
  if (lengthKey(sport) !== 'volleyball' || tieSpecOf(sport, rules) || summary.tie) return summary;
  const ss = { ...summary };
  const loser = winnerSide === 'A' ? 'B' : 'A';
  const bo = rules.bestOf ?? bestOfFor(sport, null) ?? 5;
  const lost = Number(ss[loser]?.score ?? 0) || 0;
  const need = rules.allGames ? bo - lost : winsNeeded(bo);
  const won = Number(ss[winnerSide]?.score ?? 0) || 0;
  if (won >= need) return ss;
  ss[winnerSide] = { ...(ss[winnerSide] ?? {}), score: need };
  if (ss.team_a_score != null || ss.team_b_score != null) { ss.team_a_score = winnerSide === 'A' ? need : lost; ss.team_b_score = winnerSide === 'B' ? need : lost; }
  ss.retirement_sets = { [winnerSide]: need - won };
  return ss;
}

/**
 * AD-58 (pickleball audit R1-1, 6 Dec 2026): a pickleball match that ends in a retirement or a conduct
 * match forfeit (a default) is recorded the USA Pickleball 2026 way — a retirement by Rule 23.A.4 (games
 * completed kept; the game in progress: the retiring side's actual score, the opponent a winning score;
 * games not played target–0), a default by Rule 22.K (every game the opponent needs at target–0; the
 * games played in this match are not kept). The game in progress is then recorded (points 0–0); games
 * won follow the recorded games; the score as played is kept under `played_games`. Not a team tie (a
 * rubber retired inside a tie is recorded by rollupTieSpec). The same summary in gives the same out
 * (an already-recorded one is unchanged), so a correction that re-completes the match is safe.
 * Easy to change: return `summary` here (the app reads whatever the server stores).
 */
export function withPickleballRulebookGames(
  sport: string | null | undefined,
  rules: MatchRules,
  summary: Record<string, any>,
  winnerSide: 'A' | 'B',
  how: 'retired' | 'defaulted',
): Record<string, any> {
  if (lengthKey(sport) !== 'pickleball' || tieSpecOf(sport, rules) || summary.tie || Array.isArray(summary.rubbers)) return summary;
  const cfg = setConfigOf(rules);
  const r: PbGameRules = { target: cfg.target, winBy2: cfg.winBy2, maxGames: cfg.maxSets, ...(cfg.allGames ? { allGames: true } : {}) };
  const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const setsOf = (k: 'A' | 'B') => (Array.isArray(summary[k]?.sets) ? (summary[k].sets as unknown[]).map(num) : []);
  const sets = { A: setsOf('A'), B: setsOf('B') };
  const n = Math.min(sets.A.length, sets.B.length);
  sets.A.length = n; sets.B.length = n;
  const inPlay = { A: num(summary.A?.points), B: num(summary.B?.points) };
  // A score typed with the result (no rallies) has the game in progress as its last game: a game nobody has won yet.
  const lead = r.winBy2 ? 2 : 1;
  const done = (a: number, b: number) => (a >= r.target && a - b >= lead) || (b >= r.target && b - a >= lead);
  if (inPlay.A + inPlay.B === 0 && n > 0 && !done(sets.A[n - 1]!, sets.B[n - 1]!)) {
    inPlay.A = sets.A.pop()!; inPlay.B = sets.B.pop()!;
  }
  const loser = winnerSide === 'A' ? 'B' : 'A';
  const g = how === 'retired' ? pbRetirementGames(sets, inPlay, loser, r) : pbForfeitGames(loser, r);
  const won = (k: 'A' | 'B') => g[k].filter((v, i) => v > (g[k === 'A' ? 'B' : 'A'][i] ?? 0)).length;
  const ss = { ...summary };
  if (!ss.played_games) ss.played_games = { A: { sets: summary.A?.sets ?? [], points: summary.A?.points ?? 0 }, B: { sets: summary.B?.sets ?? [], points: summary.B?.points ?? 0 } };
  ss.A = { ...(ss.A ?? {}), sets: g.A, points: 0, score: won('A') };
  ss.B = { ...(ss.B ?? {}), sets: g.B, points: 0, score: won('B') };
  if (ss.team_a_score != null || ss.team_b_score != null) { ss.team_a_score = won('A'); ss.team_b_score = won('B'); }
  ss.rulebook_games = how === 'retired' ? 'usap_23a4' : 'usap_22k';
  return ss;
}

/**
 * N-R7-S151 (SIDE-X1b-1): a walkover taken back. An abandoned knockout match given to one side
 * (football 3–0) and then replayed ('Replay the rest') or left to stand went on showing the
 * walkover's 3–0: the replay is played on from the score it stopped at (0–0), as its page says.
 * The score before the walkover comes back (walkover_played; an older row without it falls back to
 * a goal sport's own goals count), with the walkover marks taken off.
 */
export function withoutWalkover(summary: Record<string, any> | null | undefined): Record<string, any> {
  const ss = { ...(summary ?? {}) };
  if (ss.walkover !== true && !ss.walkover_score && !ss.walkover_played) return ss;
  const was = ss.walkover_played as { A?: unknown; B?: unknown } | undefined;
  const wo = ss.walkover_score as Record<string, unknown> | undefined;
  for (const k of ['A', 'B'] as const) {
    if (was && typeof was === 'object' && k in was) {
      if (was[k] == null) delete ss[k]; else ss[k] = was[k];
    } else if (wo && ss[k] && typeof ss[k] === 'object') {
      const side = { ...ss[k] };
      if (typeof side.goals === 'number') side.score = side.goals; else delete side.score;
      if (ss.walkover_sets) delete side.sets;
      ss[k] = side;
    }
  }
  for (const key of ['walkover', 'walkover_score', 'walkover_sets', 'walkover_played', 'walkover_reason']) delete ss[key];
  return ss;
}
