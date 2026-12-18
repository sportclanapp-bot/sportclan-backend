/**
 * BUILD Stage 4 · a tournament's tournament-wide settings (migration 116,
 * `tournaments.settings`): one versioned JSON object, `{ v: 1, ... }`.
 *
 * Every option is optional, and an absent one (or a NULL column) means exactly
 * what the tournament did before Stage 4 — so older apps, which never send it,
 * create the same tournaments they always did.
 *
 * Byte-identical in both repos:
 *   sportclan-v2/src/tournament/tournamentSettings.ts
 *   sportclan-backend/src/utils/tournamentSettings.ts
 * `tournamentSettingsParity` tests fail if they differ. A pure description of
 * the options, their sport presets and their limits; its one import is the
 * shared ladder / box rules (Stage 9 · T16), byte-identical beside it.
 */

import { boxSettingsProblem, ladderSettingsProblem, LADDER_SPORTS, type BoxSettings, type LadderSettings } from './ladderBox';

export type Refusal = { error: string; code: string };
const refuse = (error: string, code = 'INVALID_TOURNAMENT_SETTINGS'): Refusal => ({ error, code });

/** Sport slug as the server normalises it: lower case, no spaces, dashes or underscores. */
export const sportKeyOf = (s: string | null | undefined): string => String(s ?? '').toLowerCase().replace(/[-_\s]/g, '');

// ── 4.1 · points template ────────────────────────────────────────────────────

/**
 * Points for a result in a league table. `noResult` null = a no-result isn't
 * counted at all (as before 4.1); a number = each side gets that many and it
 * counts as played. `walkoverWin` / `walkoverLoss` null = a walkover scores like
 * any win / loss. `sets` (volleyball) scores a win by how it was won: a
 * straight win (the loser more than one set short) or one that went the
 * distance, `[winner, loser]` each.
 */
export type PointsTemplate = {
  win: number;
  draw: number;
  loss: number;
  noResult: number | null;
  walkoverWin: number | null;
  walkoverLoss: number | null;
  sets: { straight: [number, number]; decider: [number, number] } | null;
  /**
   * Stage 16 · HK1: a level league match decided by a tie-break — a shoot-out
   * (football, hockey) or a super over (cricket): the winner's and the loser's
   * points. null = scored like any win / loss (as before; every tournament made
   * before this keeps that). FIH Pro League: 2 and 1.
   */
  shootoutWin?: number | null;
  shootoutLoss?: number | null;
  /**
   * 4b-TT-1 (table tennis 4b re-audit, 6 Dec 2026): the loser's points for a match it didn't finish — it retired, or
   * was defaulted during play. null = scored like any loss (as before; every tournament made before this keeps that).
   * ITTF 3.7.5.1: 0 (table tennis's preset, new tournaments).
   */
  unfinishedLoss?: number | null;
};

const tpl = (win: number, draw: number, loss: number, extra: Partial<PointsTemplate> = {}): PointsTemplate => ({
  win, draw, loss, noResult: null, walkoverWin: null, walkoverLoss: null, sets: null, ...extra,
});

/** P2C-27 · the formats whose table matches can be set to go to a super over when tied. */
export const TIED_MATCH_FORMATS: ReadonlySet<string> = new Set(['league', 'round_robin', 'groups_knockout']);
/** Stage 16 · HK1: the sports whose level league match can be decided by a tie-break (a shoot-out; cricket's super over). */
export const SHOOTOUT_POINT_SPORTS: ReadonlySet<string> = new Set(['cricket', 'football', 'hockey']);
/**
 * F149 (launch test plan): the sports whose tie-break points can ever count — a cricket super over is
 * played only in a knockout or a series game, never in the league or group matches a table counts.
 * The form offers these; the server still takes cricket's (older apps send them), which count for nothing.
 * P2C-27 (3 Dec 2026): cricket's count too once a tournament sends a tied league match to a super over
 * (settings.tiedMatch) — the form offers them then (the app's own list).
 */
export const SHOOTOUT_POINTS_OFFERED: ReadonlySet<string> = new Set(['football', 'hockey']);

/** Stage 11 · PB3: the team-tie sports, whose ties can score a win in the deciding match apart (MLP: 3 / 2 / 1 / 0). */
export const TIE_POINT_SPORTS: ReadonlySet<string> = new Set(['badminton', 'tennis', 'tabletennis', 'pickleball', 'carrom']); // Stage 12 · CH5: carrom team events too
/** Sports where a match can end level. The others hide the draw field. */
export const DRAW_SPORTS = new Set(['cricket', 'football', 'hockey', 'chess']);

/**
 * Each sport's usual template, offered on the form for a new tournament.
 * - cricket: 2 a win, 1 a tie or no result (the local leagues and the IPL);
 * - football / hockey: 3 / 1 / 0;
 * - basketball: FIBA 2 a win, 1 a loss, 0 a forfeit;
 * - volleyball: FIVB 3–0 or 3–1 → 3 / 0, 3–2 → 2 / 1;
 * - table tennis: ITTF 2 a win, 1 a loss, 0 a walkover or an unfinished match (retired / defaulted — ITTF 3.7.5.1);
 * - badminton / tennis / pickleball / carrom: ranked on matches won, 1 / 0;
 * - chess: 1 / ½ / 0, a forfeit 0.
 * Sports with no draws carry a draw halfway between win and loss; it is only
 * used if an organiser records one.
 */
export function pointsPresetFor(sport: string | null | undefined): PointsTemplate {
  switch (sportKeyOf(sport)) {
    case 'cricket': return tpl(2, 1, 0, { noResult: 1 });
    case 'basketball': return tpl(2, 1.5, 1, { walkoverLoss: 0 });
    case 'volleyball': return tpl(3, 1.5, 0, { sets: { straight: [3, 0], decider: [2, 1] } });
    case 'tabletennis': return tpl(2, 1.5, 1, { walkoverLoss: 0, unfinishedLoss: 0 }); // 4b-TT-1: ITTF 3.7.5.1
    case 'badminton': case 'tennis': case 'pickleball': case 'carrom': return tpl(1, 0.5, 0);
    case 'chess': return tpl(1, 0.5, 0, { walkoverLoss: 0 });
    // Stage 16 · HK1: FIH's 3 / 2 / 1 / 0 — a shoot-out win 2, a shoot-out loss 1 (new tournaments; older ones keep theirs).
    case 'hockey': return tpl(3, 1, 0, { shootoutWin: 2, shootoutLoss: 1 });
    // Audit #80 (Dipak, 11 Oct 2026): football too — a shoot-out win 2, a
    // shoot-out loss 1, for NEW tournaments (a tournament keeps the points it
    // was made with). Cricket keeps a full win for a super over (IPL).
    case 'football': return tpl(3, 1, 0, { shootoutWin: 2, shootoutLoss: 1 });
    default: return tpl(3, 1, 0);
  }
}

const POINT_MAX = Number.MAX_SAFE_INTEGER; // Stage 13 · CR3 (Dipak): no top on points
const isPoint = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= POINT_MAX && Number.isInteger(x * 2);

export function pointsRefusal(sport: string | null | undefined, p: unknown): Refusal | null {
  if (p === undefined || p === null) return null;
  if (typeof p !== 'object' || Array.isArray(p)) return refuse('The points template must be an object.');
  const t = p as Record<string, unknown>;
  for (const k of ['win', 'draw', 'loss'] as const) {
    if (!isPoint(t[k])) return refuse(`Points for a ${k} must be 0 or more, in halves.`);
  }
  const win = t.win as number, draw = t.draw as number, loss = t.loss as number;
  if (!(win > loss)) return refuse('A win has to be worth more than a loss.');
  if (draw < loss || draw > win) return refuse('A draw has to be worth between a loss and a win.');
  for (const k of ['noResult', 'walkoverWin', 'walkoverLoss'] as const) {
    if (t[k] != null && !isPoint(t[k])) return refuse(`Points for a ${k === 'noResult' ? 'no result' : k === 'walkoverWin' ? 'walkover win' : 'walkover loss'} must be 0 or more, in halves.`);
  }
  if (t.noResult != null && (t.noResult as number) > win) return refuse('A no result can’t be worth more than a win.');
  if (t.walkoverLoss != null && (t.walkoverLoss as number) > loss) return refuse('A walkover loss can’t be worth more than a loss.');
  if (t.walkoverWin != null && (t.walkoverWin as number) > win) return refuse('A walkover win can’t be worth more than a win.');
  // 4b-TT-1: a retired / defaulted loss — 0 or more, in halves, no more than a loss.
  if (t.unfinishedLoss != null && !isPoint(t.unfinishedLoss)) return refuse('Points for a retired or defaulted loss must be 0 or more, in halves.');
  if (t.unfinishedLoss != null && (t.unfinishedLoss as number) > loss) return refuse('A retired or defaulted loss can’t be worth more than a loss.');
  // Stage 16 · HK1: a tie-break's points (a shoot-out, a super over) — between a loss and a win, the winner's at least the loser's.
  if (t.shootoutWin != null || t.shootoutLoss != null) {
    const what = sportKeyOf(sport) === 'cricket' ? 'super-over' : 'shoot-out';
    if (!SHOOTOUT_POINT_SPORTS.has(sportKeyOf(sport))) return refuse('Points for a shoot-out are for football, hockey and cricket (a super over).');
    for (const k of ['shootoutWin', 'shootoutLoss'] as const) {
      if (t[k] != null && !isPoint(t[k])) return refuse(`Points for a ${what} ${k === 'shootoutWin' ? 'win' : 'loss'} must be 0 or more, in halves.`);
    }
    if (t.shootoutWin != null && (t.shootoutWin as number) > win) return refuse(`A ${what} win can’t be worth more than a win.`);
    if (t.shootoutLoss != null && (t.shootoutLoss as number) < loss) return refuse(`A ${what} loss can’t be worth less than a loss.`);
    if ((t.shootoutWin ?? win) as number < ((t.shootoutLoss ?? loss) as number)) return refuse(`A ${what} win has to be worth at least a ${what} loss.`);
  }
  if (t.sets != null) {
    // Stage 11 · PB3: and team ties — a tie won in its deciding match (MLP 3/2/1/0).
    if (sportKeyOf(sport) !== 'volleyball' && !TIE_POINT_SPORTS.has(sportKeyOf(sport))) return refuse('Points by set score are for volleyball, and by the deciding match for team ties.');
    const s = t.sets as Record<string, unknown>;
    const pair = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2 && isPoint(x[0]) && isPoint(x[1]) && x[0] > x[1];
    if (typeof s !== 'object' || !pair(s.straight) || !pair(s.decider)) {
      return refuse('Set-score points need a winner and loser value for a straight win and for one that goes the distance, the winner’s higher.');
    }
    if (s.decider[0] > s.straight[0]) return refuse('A win that goes the distance can’t be worth more than a straight win.');
  }
  return null;
}

/** The stored template: only the known fields, nulls where not set. */
export function storedPoints(p: Record<string, any>): PointsTemplate {
  return {
    win: p.win, draw: p.draw, loss: p.loss,
    noResult: p.noResult ?? null,
    walkoverWin: p.walkoverWin ?? null,
    walkoverLoss: p.walkoverLoss ?? null,
    sets: p.sets ? { straight: [p.sets.straight[0], p.sets.straight[1]], decider: [p.sets.decider[0], p.sets.decider[1]] } : null,
    // Stage 16 · HK1: kept only when set (every other template stays as it was).
    ...(p.shootoutWin != null ? { shootoutWin: p.shootoutWin } : {}),
    ...(p.shootoutLoss != null ? { shootoutLoss: p.shootoutLoss } : {}),
    ...(p.unfinishedLoss != null ? { unfinishedLoss: p.unfinishedLoss } : {}), // 4b-TT-1
  };
}

// ── 4.2 · tie-break order ────────────────────────────────────────────────────
// Stored in tournaments.tiebreaker_rules (a list of these names), read by the
// standings ladder after points. Points always come first; the team id is the
// last word when everything else is level.

export type TiebreakToken =
  | 'head_to_head' | 'wins' | 'nrr' | 'score_diff' | 'score_scored' | 'score_ratio'
  | 'buchholz' | 'sonneborn_berger' | 'points_diff' | 'games_diff' | 'fair_play'
  // Stage 9 · T4: the next level down won, and its share (tennis: games; the rally
  // sports: points), and — the ATP Finals' second step — matches played.
  | 'points_won' | 'points_pct' | 'played'
  // Stage 10 · TT4: counted only in the matches between the tied teams (ITTF's
  // games and points ratios among the tied, UEFA's head-to-head goals); after
  // a team is separated the rest are ranked again among themselves, then lots.
  | 'h2h_score_diff' | 'h2h_score_scored' | 'h2h_score_ratio' | 'h2h_points_diff' | 'h2h_points_ratio'
  // F-T-1 (table tennis, 4 Dec 2026) · ITTF 3.7.5.4: a team event's games won ÷ lost between the tied (every rubber's).
  | 'h2h_games_ratio'
  // Stage 11 follow-up · USA Pickleball 15.B.4: point difference against the next-placed team.
  | 'points_diff_vs_next'
  // Stage 12 · CH1 · FIDE C.07 (2026), chess: Buchholz Cut-1 and Median-1, wins with Black,
  // games with Black, progressive score, average rating of opponents; CH9 · Koya (round robin).
  | 'buchholz_cut1' | 'buchholz_median' | 'wins_black' | 'games_black' | 'progressive' | 'aro' | 'koya'
  // CH-3 B (Dipak, 4 Dec 2026): the tournament performance rating (FIDE C.07: ARO + dp).
  | 'tpr'
  // Stage 14 · VB5 · FIVB: rally points won ÷ lost over every match; and the table's points placed by the
  // order itself (FIVB ranks on matches won first, then match points).
  | 'points_ratio' | 'match_points'
  // Stage 15 · BB5 · FIBA 3x3 D.1: win ratio (games played can differ) and the average points scored (each game capped at 21; forfeits out).
  | 'win_ratio' | 'avg_points_capped'
  // BD-12 (Dipak, 3 Dec 2026: A) · BWF GCR 16.2 / 16.3: the match between them decides only when exactly two are
  // level; with three or more it waits until the steps after it leave two (then their match), else lots.
  | 'h2h_two';

const ALIASES: Record<string, TiebreakToken> = {
  head_to_head: 'head_to_head', h2h: 'head_to_head', head2head: 'head_to_head', headtohead: 'head_to_head',
  wins: 'wins', won: 'wins',
  nrr: 'nrr', run_rate: 'nrr', net_run_rate: 'nrr', netrunrate: 'nrr',
  score_diff: 'score_diff', score_difference: 'score_diff', goal_difference: 'score_diff', goal_diff: 'score_diff', gd: 'score_diff',
  score_scored: 'score_scored', score_for: 'score_scored', goals_for: 'score_scored', gf: 'score_scored', runs_scored: 'score_scored', points_scored: 'score_scored',
  score_ratio: 'score_ratio', set_ratio: 'score_ratio', game_ratio: 'score_ratio', goal_ratio: 'score_ratio',
  buchholz: 'buchholz',
  sonneborn_berger: 'sonneborn_berger', sb: 'sonneborn_berger', 'sonneborn-berger': 'sonneborn_berger',
  // Badminton gap 10: rally points won minus lost (BWF's last tie-break).
  points_diff: 'points_diff', point_difference: 'points_diff', points_difference: 'points_diff', rally_points_diff: 'points_diff',
  // Badminton 7.16: games won minus lost over every rubber of a team tie.
  games_diff: 'games_diff', games_difference: 'games_diff', game_difference: 'games_diff',
  // Stage 8 · F8: FIFA fair-play points from the cards (football, hockey).
  fair_play: 'fair_play', fairplay: 'fair_play', fair_play_points: 'fair_play', discipline: 'fair_play',
  // Stage 9 · T4.
  points_won: 'points_won', games_won: 'points_won', total_games: 'points_won', rally_points_won: 'points_won',
  points_pct: 'points_pct', games_pct: 'points_pct', game_percentage: 'points_pct', points_percentage: 'points_pct',
  played: 'played', matches_played: 'played',
  // Stage 10 · TT4.
  h2h_score_diff: 'h2h_score_diff', h2h_goal_difference: 'h2h_score_diff', h2h_score_scored: 'h2h_score_scored', h2h_goals_for: 'h2h_score_scored',
  h2h_score_ratio: 'h2h_score_ratio', h2h_game_ratio: 'h2h_score_ratio', h2h_set_ratio: 'h2h_score_ratio',
  h2h_points_diff: 'h2h_points_diff', h2h_points_ratio: 'h2h_points_ratio',
  h2h_games_ratio: 'h2h_games_ratio', // F-T-1
  points_diff_vs_next: 'points_diff_vs_next', point_difference_vs_next: 'points_diff_vs_next',
  // Stage 12 · CH1 / CH9 · FIDE's codes too.
  bh: 'buchholz', buchholz_cut1: 'buchholz_cut1', bh_c1: 'buchholz_cut1', 'bh-c1': 'buchholz_cut1', buchholz_cut_1: 'buchholz_cut1',
  buchholz_median: 'buchholz_median', bh_m1: 'buchholz_median', median_buchholz: 'buchholz_median',
  wins_black: 'wins_black', bwg: 'wins_black', wins_with_black: 'wins_black', games_black: 'games_black', bpg: 'games_black', games_with_black: 'games_black',
  progressive: 'progressive', ps: 'progressive', progressive_score: 'progressive', cumulative: 'progressive',
  aro: 'aro', average_rating_opponents: 'aro', avg_opp_rating: 'aro', koya: 'koya', ks: 'koya', koya_system: 'koya',
  tpr: 'tpr', performance: 'tpr', performance_rating: 'tpr', // CH-3 B
  // Stage 14 · VB5.
  points_ratio: 'points_ratio', point_ratio: 'points_ratio', rally_points_ratio: 'points_ratio', match_points: 'match_points',
  win_ratio: 'win_ratio', win_pct: 'win_ratio', avg_points_capped: 'avg_points_capped', points_average: 'avg_points_capped', // Stage 15 · BB5
  h2h_two: 'h2h_two', head_to_head_two: 'h2h_two', h2h_if_two: 'h2h_two', // BD-12
};

/** Stage 12 · CH1 / CH9: the tie-breaks only chess has. */
const CHESS_TIEBREAKS = new Set<string>(['buchholz', 'sonneborn_berger', 'buchholz_cut1', 'buchholz_median', 'wins_black', 'games_black', 'progressive', 'aro', 'koya', 'tpr']); // CH-3: tpr

/** A stored or typed name as its canonical token, or null for one the table doesn't know. */
export function tiebreakToken(x: unknown): TiebreakToken | null {
  return typeof x === 'string' ? ALIASES[x.toLowerCase().trim()] ?? null : null;
}

/** The tie-breaks this sport can use (run rate is cricket's; Buchholz and Sonneborn-Berger chess's). */
export function tiebreaksFor(sport: string | null | undefined): TiebreakToken[] {
  const key = sportKeyOf(sport);
  const all: TiebreakToken[] = ['match_points', 'head_to_head', 'h2h_two', 'h2h_score_diff', 'h2h_score_scored', 'h2h_score_ratio', 'h2h_games_ratio', 'h2h_points_diff', 'h2h_points_ratio', 'wins', 'played', 'nrr', 'score_diff', 'score_scored', 'score_ratio', 'games_diff', 'points_diff', 'points_ratio', 'points_diff_vs_next', 'points_won', 'points_pct', 'win_ratio', 'avg_points_capped', 'fair_play', 'buchholz', 'buchholz_cut1', 'buchholz_median', 'sonneborn_berger', 'koya', 'progressive', 'wins_black', 'games_black', 'aro', 'tpr'];
  const rally = key === 'badminton' || key === 'tabletennis' || key === 'volleyball' || key === 'pickleball';
  // Stage 9 · T4: every sport scored in sets of games or points — tennis's games, the rally sports' points.
  // Stage 13 · CR8: carrom's games too (ICF's "net score": the points over every game).
  const inSets = rally || key === 'tennis' || key === 'carrom';
  return all.filter((t) => (t === 'nrr' ? key === 'cricket' : CHESS_TIEBREAKS.has(t) ? key === 'chess'
    : t === 'points_diff' || t === 'points_ratio' || t === 'points_won' || t === 'points_pct' || t === 'h2h_points_diff' || t === 'h2h_points_ratio' || t === 'points_diff_vs_next' ? inSets
      : t === 'h2h_score_diff' || t === 'h2h_score_scored' || t === 'h2h_score_ratio' ? key !== 'chess'
      : t === 'avg_points_capped' ? key === 'basketball' // Stage 15 · BB5: 3x3's
      : t === 'h2h_two' ? key === 'badminton' // BD-12: BWF's
      : t === 'played' ? key === 'tennis'
        : t === 'games_diff' || t === 'h2h_games_ratio' ? key === 'badminton' || key === 'tabletennis' : t === 'fair_play' ? key === 'football' || key === 'hockey' : true));
}

/** How a tie-break reads for this sport ("Goal difference", "Set ratio"). */
/** 7.16: `tie` — the tournament plays team ties, so its score is rubbers. */
export function tiebreakLabel(sport: string | null | undefined, t: TiebreakToken, tie = false): string {
  const key = sportKeyOf(sport);
  const unit = tie ? 'Rubber' : key === 'football' || key === 'hockey' ? 'Goal'
    : key === 'cricket' ? 'Run'
      : key === 'basketball' ? 'Point'
        : key === 'volleyball' || key === 'tennis' ? 'Set'
          : key === 'chess' ? 'Score' : 'Game';
  // Stage 12 · CH5: a team chess table — game points (each board's), match points first.
  if (key === 'chess' && tie && (t === 'score_scored' || t === 'score_diff')) return t === 'score_scored' ? 'Game points' : 'Game point difference';
  if ((t as string) === 'score_rate') return 'Net run rate'; // N-R7-204: the server's name for it (best_next.skipped)
  switch (t) {
    case 'head_to_head': return key === 'chess' ? 'Direct encounter' : 'Head-to-head'; // Stage 12 · CH1: FIDE's word
    case 'h2h_two': return 'Head-to-head (when two are level)'; // BD-12
    case 'wins': return 'Wins';
    case 'nrr': return 'Net run rate';
    case 'score_diff': return `${unit} difference`;
    case 'score_scored': return unit === 'Score' ? 'Score' : `${unit}s ${unit === 'Set' || unit === 'Game' || unit === 'Rubber' ? 'won' : 'scored'}`; // N-R7-81: rubbers are won
    case 'score_ratio': return key === 'tennis' && !tie ? 'Sets won %' : `${unit} ratio`; // Stage 9 · T4: the ATP's words
    case 'buchholz': return 'Buchholz';
    case 'sonneborn_berger': return 'Sonneborn-Berger';
    // Stage 9 · T4: tennis's next level down is games; the rally sports', points.
    case 'points_diff': return key === 'tennis' ? 'Game difference' : key === 'carrom' ? 'Net score (points difference)' : 'Points difference'; // Stage 13 · CR8
    case 'points_won': return key === 'tennis' ? 'Games won' : 'Points won';
    case 'points_pct': return key === 'tennis' ? 'Games won %' : 'Points won %';
    case 'played': return 'Matches played (more first)';
    case 'games_diff': return 'Games difference';
    case 'fair_play': return 'Fair play (cards)';
    // Stage 10 · TT4: only the matches between the tied teams.
    case 'h2h_score_diff': return `${unit} difference between them`;
    case 'h2h_score_scored': return `${unit}s ${unit === 'Set' || unit === 'Game' || unit === 'Rubber' ? 'won' : 'scored'} between them`;
    case 'h2h_score_ratio': return `${unit} ratio between them`;
    case 'h2h_games_ratio': return 'Games ratio between them'; // F-T-1
    case 'h2h_points_diff': return key === 'tennis' ? 'Game difference between them' : 'Points difference between them';
    case 'h2h_points_ratio': return key === 'tennis' ? 'Game ratio between them' : 'Points ratio between them';
    // Stage 11 follow-up · USA Pickleball 15.B.4.
    case 'points_diff_vs_next': return key === 'tennis' ? 'Game difference against the next-placed' : 'Points difference against the next-placed';
    // Stage 12 · CH1 / CH9.
    case 'buchholz_cut1': return 'Buchholz Cut-1';
    case 'buchholz_median': return 'Median Buchholz';
    case 'wins_black': return 'Wins with Black';
    case 'games_black': return 'Games with Black';
    case 'progressive': return 'Progressive score';
    case 'aro': return 'Average rating of opponents';
    case 'tpr': return 'Performance rating (TPR)'; // CH-3 B
    case 'koya': return 'Koya';
    // Stage 14 · VB5.
    case 'points_ratio': return key === 'tennis' ? 'Game ratio' : 'Points ratio';
    case 'match_points': return key === 'chess' ? 'Match points' : 'Match points (the table’s points)';
    case 'win_ratio': return 'Win ratio';
    case 'avg_points_capped': return 'Average points scored (each game up to 21; forfeits left out)';
  }
}

/** The order a table uses when the organiser sets none (the standings ladder's default), for this sport. */
export function defaultTiebreaks(sport: string | null | undefined): TiebreakToken[] {
  const key = sportKeyOf(sport);
  return (['head_to_head', 'nrr', 'score_diff', 'score_scored'] as TiebreakToken[]).filter((t) => t !== 'nrr' || key === 'cricket');
}

/**
 * N-FMT-2 (launch test plan): a Swiss's order when the organiser sets none — chess's Buchholz order
 * for chess (BUILD 4.15), the sport's own standard for every other sport (the form showed that, and
 * the server refuses Buchholz for them).
 */
export function swissDefaultTiebreaks(sport: string | null | undefined): TiebreakToken[] {
  return sportKeyOf(sport) === 'chess' ? ['buchholz', 'sonneborn_berger', 'wins'] : defaultTiebreaks(sport);
}

/** Stage 14 · VB5 · the FIVB-style ratios for any rally sport's pools: matches won, match points, games ratio, points ratio, then between them. */
const RATIOS_PRESET: { key: string; label: string; order: TiebreakToken[] } = { key: 'ratios', label: 'Ratios (wins, match points, games ratio, points ratio)', order: ['wins', 'match_points', 'score_ratio', 'points_ratio', 'head_to_head'] };

/** The sport's recognised orders, offered as presets on the form. The first is the default. */
export function tiebreakPresetsFor(sport: string | null | undefined, tie = false): Array<{ key: string; label: string; order: TiebreakToken[] }> {
  // The standard is also a recognised order for some sports; the chip says so.
  // AS-10 B (Dipak, 4 Dec 2026): no Indian governing body is named in the app — football's standard reads by what it does.
  const standardName = ({ football: 'Head-to-head first', basketball: 'Standard (FIBA)' } as Record<string, string>)[sportKeyOf(sport)] ?? 'Standard';
  const out = [{ key: 'default', label: standardName, order: defaultTiebreaks(sport) }];
  switch (sportKeyOf(sport)) {
    case 'cricket': out.push({ key: 'cricket', label: 'Run rate, then wins', order: ['nrr', 'wins', 'head_to_head'] }); break;
    case 'football':
      out.push({ key: 'local', label: 'Goal difference first', order: ['score_diff', 'score_scored', 'head_to_head'] });
      // Stage 8 · F8: FIFA World Cup 2026 Regulations Art. 13 — among the tied: points, goal difference and goals in the matches
      // between them (again among those still level), then overall goal difference and goals, then fair play (audit R1-1, 9 Dec 2026:
      // the head-to-head goal steps were missing). Stored orders keep what they hold.
      out.push({ key: 'fifa', label: 'FIFA (between them first, then overall, fair play)', order: ['head_to_head', 'h2h_score_diff', 'h2h_score_scored', 'score_diff', 'score_scored', 'fair_play'] });
      // Stage 10 · TT4: UEFA — points, goal difference and goals in the matches between them, then overall.
      out.push({ key: 'uefa', label: 'UEFA (goals between them first)', order: ['head_to_head', 'h2h_score_diff', 'h2h_score_scored', 'score_diff', 'score_scored'] });
      break;
    case 'hockey': out.push({ key: 'fih', label: 'FIH (wins first)', order: ['wins', 'score_diff', 'score_scored', 'head_to_head'] }); break;
    // Stage 15 · BB5 · FIBA D.1 exactly: head-to-head, then difference and points between the tied, then overall — the
    // tied are ranked again from the top whenever one is separated; and FIBA 3x3's D.1 (win ratio, head-to-head, capped average).
    case 'basketball':
      out.push({ key: 'fiba_d1', label: 'FIBA D.1 (between the tied, then overall)', order: ['head_to_head', 'h2h_score_diff', 'h2h_score_scored', 'score_diff', 'score_scored'] });
      out.push({ key: 'fiba_3x3', label: 'FIBA 3x3 (win ratio, head-to-head, average points)', order: ['win_ratio', 'head_to_head', 'avg_points_capped'] });
      break;
    case 'volleyball':
      out.push({ key: 'fivb', label: 'FIVB (wins, match points, set ratio)', order: ['wins', 'match_points', 'score_ratio', 'head_to_head'] }); // F160: match points placed (they used to go first)
      // Stage 14 · VB5 · FIVB pools (Club World Championship, VNL): matches won, match points, set ratio, points ratio, then between them.
      out.push({ key: 'fivb_full', label: 'FIVB full (wins, match points, set ratio, points ratio)', order: ['wins', 'match_points', 'score_ratio', 'points_ratio', 'head_to_head'] });
      break;
    // Stage 10 · TT4: ITTF — among the tied only: matches, games ratio, points ratio, then lots.
    // F-T-1 (4 Dec 2026) · ITTF 3.7.5.4: a team event goes matches, then rubbers, games and points between the tied.
    case 'tabletennis': out.push(tie
      ? { key: 'ittf', label: 'ITTF (among the tied: matches, rubbers, games, points)', order: ['head_to_head', 'h2h_score_ratio', 'h2h_games_ratio', 'h2h_points_ratio'] }
      : { key: 'ittf', label: 'ITTF (among the tied: matches, games, points)', order: ['head_to_head', 'h2h_score_ratio', 'h2h_points_ratio'] }, RATIOS_PRESET); break; // Stage 14 · VB5
    // Badminton gap 10 → BD-12 (Dipak, 3 Dec 2026: A): BWF GCR 16.2 exactly — matches won (the points); two level → their
    // match; three or more → games difference, then points difference, their match once two are left, then lots.
    case 'badminton':
      out.push({ key: 'bwf', label: 'BWF (two level: their match; three or more: games, points)', order: ['h2h_two', 'score_diff', 'points_diff'] });
      // Stage 10 · TT4: the same steps counted only between the tied players.
      out.push({ key: 'between', label: 'Among the tied only (games, points)', order: ['head_to_head', 'h2h_score_diff', 'h2h_points_diff'] });
      // 7.16: a team event — ties won (the points); then as GCR 16.3 (BD-12): two level → their tie; three or more →
      // rubbers, games, points difference, their tie once two are left.
      if (tie) out.push({ key: 'bwf_team', label: 'BWF team (two level: their tie; three or more: rubbers, games, points)', order: ['h2h_two', 'score_diff', 'games_diff', 'points_diff'] });
      out.push(RATIOS_PRESET); // Stage 14 · VB5
      break;
    // Stage 9 · T4: ATP Finals — wins, then matches played, head-to-head, sets %, games %;
    // and the Maharashtra inter-club way — total games won.
    case 'tennis':
      out.push({ key: 'atp', label: 'ATP Finals (played, head-to-head, sets %, games %)', order: ['wins', 'played', 'head_to_head', 'score_ratio', 'points_pct'] });
      out.push({ key: 'games', label: 'Total games won', order: ['points_won', 'head_to_head'] });
      break;
    // Stage 11 · PB7: USA Pickleball 15.B.4 — head-to-head, point difference over
    // every game, point difference between them, then points scored.
    // Stage 11 follow-up: and 15.B.4's 4th step, point difference against the next-placed team.
    case 'pickleball': out.push({ key: 'usap', label: 'USA Pickleball (head-to-head, points)', order: ['head_to_head', 'points_diff', 'h2h_points_diff', 'points_diff_vs_next', 'points_won'] }, RATIOS_PRESET); break; // Stage 14 · VB5
    // Stage 13 · CR8: the ICF Swiss League — ties split on net score.
    case 'carrom': out.push({ key: 'icf_swiss', label: 'ICF Swiss League (net score)', order: ['points_diff', 'head_to_head', 'wins'] }); break;
    case 'chess':
      out.push({ key: 'fide_rr', label: 'Sonneborn-Berger', order: ['sonneborn_berger', 'head_to_head', 'wins'] });
      out.push({ key: 'fide_swiss', label: 'Buchholz', order: ['buchholz', 'sonneborn_berger', 'wins'] });
      // Stage 12 · CH1: every AICF / MCA circular — BH Cut-1, BH, SB, direct encounter, wins, wins with Black.
      // AS-10 B (Dipak, 4 Dec 2026; 11 Dec 2026): no Indian body named in a label — the keys stay ('aicf', 'aicf_team').
      out.push({ key: 'aicf', label: 'Open (Cut-1, Buchholz, SB, wins)', order: ['buchholz_cut1', 'buchholz', 'sonneborn_berger', 'head_to_head', 'wins', 'wins_black'] });
      // Stage 12 · CH5: team chess — AICF National Team (match points, direct encounter, game points, SB) and
      // the National Schools Team's order; the Olympiad's game points then Buchholz.
      if (tie) {
        out.push({ key: 'aicf_team', label: 'Team (encounter, game points, SB)', order: ['head_to_head', 'score_scored', 'sonneborn_berger'] });
        out.push({ key: 'team_gp', label: 'Game points first (then Buchholz)', order: ['score_scored', 'buchholz', 'head_to_head'] });
      }
      // CH9: FIDE round robin — SB, direct encounter, wins, Koya.
      out.push({ key: 'fide_rr_koya', label: 'Round robin (SB, encounter, wins, Koya)', order: ['sonneborn_berger', 'head_to_head', 'wins', 'koya'] });
      break;
    default: break;
  }
  // An order the same as the standard isn't offered twice.
  return out.filter((p, i) => i === 0 || JSON.stringify(p.order) !== JSON.stringify(out[0]!.order));
}


/**
 * Stage 13 · CR8 · a Swiss set up in one tap: the points, the tie-breaks and
 * (where the sport has one) each game's rule, as the governing body runs it.
 * - carrom: the ICF Swiss League (ICF Cup 2015, World Cup 2018) — one game a
 *   round, 25 points, 8 boards or 45 minutes, whichever first; 2 a win, 1 a
 *   draw, 0 a loss; ties on net score; men and women on one list (no category).
 * - chess: an AICF open — 1 / ½ / 0, the AICF circulars' tie-breaks.
 * The organiser can change any of it afterwards.
 */
export type SwissPreset = { key: string; label: string; hint: string; points: PointsTemplate; tiebreaks: TiebreakToken[]; scoring: string | null };
export function swissPresetsFor(sport: string | null | undefined): SwissPreset[] {
  const key = sportKeyOf(sport);
  const tb = (k: string) => tiebreakPresetsFor(sport).find((p) => p.key === k)?.order ?? defaultTiebreaks(sport);
  if (key === 'carrom') return [{ key: 'icf_swiss', label: 'ICF Swiss League', hint: 'One game a round: 25 points, 8 boards or 45 min, whichever first · 2 points a win · ties on net score', points: tpl(2, 1, 0), tiebreaks: tb('icf_swiss'), scoring: '1x25b8m45' }];
  if (key === 'chess') return [{ key: 'aicf', label: 'Open Swiss', hint: '1 / ½ / 0 · Buchholz Cut-1, Buchholz, Sonneborn-Berger, direct encounter, wins, wins with Black', points: tpl(1, 0.5, 0, { walkoverLoss: 0 }), tiebreaks: tb('aicf'), scoring: null }];
  return [];
}

/** Why a tie-break list can't be stored (null = fine). Points is implied first, so it's dropped, not refused. */
export function tiebreakRefusal(sport: string | null | undefined, list: unknown): Refusal | null {
  if (list === undefined || list === null) return null;
  const bad = (error: string) => refuse(error, 'INVALID_TIEBREAKS');
  if (!Array.isArray(list)) return bad('Tie-breaks must be a list.');
  const allowed = new Set(tiebreaksFor(sport));
  const seen = new Set<TiebreakToken>();
  for (const x of list) {
    if (typeof x === 'string' && ['points', 'pts'].includes(x.toLowerCase().trim())) continue;
    const t = tiebreakToken(x);
    if (!t) return bad(`“${String(x).slice(0, 40)}” isn’t a tie-break.`);
    if (!allowed.has(t)) return bad(`${tiebreakLabel(sport, t)} isn’t a tie-break for this sport.`);
    if (seen.has(t)) return bad(`${tiebreakLabel(sport, t)} is in the list twice.`);
    seen.add(t);
  }
  // Oct 2026: no cap on the list — each tie-break once (above).
  return null;
}

/** The list to store: canonical names, points dropped (it always comes first). */
export function storedTiebreaks(list: unknown[]): TiebreakToken[] {
  return list.map(tiebreakToken).filter((t): t is TiebreakToken => !!t);
}

// ── the settings object ──────────────────────────────────────────────────────

export type TournamentSettings = {
  v: 1;
  points?: PointsTemplate;
  /** 4.5 · groups → knockout: the best next-placed teams fill the knockout's byes. */
  bestThirds?: boolean;
  /** 4.6 · the draw's order: entry time, a random draw, or the organiser's seeds. Absent = seeds if set, then entry time (as before). */
  seeding?: SeedingMode;
  /** 4.8 · a walkover's score: goals / points for the winner (football, hockey, basketball), or a straight win in the fixture's length ("straight": 3–0 in a best of 5, 1–0 in chess). Absent = as before (football by its rules, others no score). */
  walkoverScore?: number | 'straight';
  /** 4.9 · minimum minutes between a team's matches when fixtures are timed (0–240). */
  restMinutes?: number;
  /** R1 run F-R1-1 · the days of the week the tournament plays (0 Sunday … 6 Saturday); absent = every day. */
  playDays?: number[];
  /** 4.11 · how a captain's entry lands: 'approval' (the organiser approves it — as before) or 'open' (in at once, up to max teams). */
  entry?: EntryMode;
  /** 4.12 · a knockout's semi-final losers play for third place. */
  thirdPlace?: boolean;
  /**
   * Stage 11 · PB4 · double elimination (USA Pickleball 15.B.1; any knockout
   * sport): a side is out after its second loss. The main draw's losers drop
   * into a back draw; the back draw's winner meets the main draw's winner in
   * the final, and if the back-draw side wins it a reset final is played.
   * Knockout and groups → knockout; no third-place match, qualifying or
   * consolation draw beside it (the back draw's final loser is third).
   */
  doubleElim?: boolean;
  /**
   * Stage 14 follow-up · VB11 · a player's gender marked for this event by
   * their captain or the organiser, when their profile doesn't say (women on
   * court). Written only by POST /matches/:id/gender-mark; the profile's own
   * gender always wins. The player is asked to add it to their profile.
   */
  genderMarks?: Record<string, 'male' | 'female'>;
  /** BG-10 B (board group, 11 Dec 2026): each entry's typed federation details, by entry team id (boardFederation.ts). Server-owned: kept as stored by an edit. */
  federation?: Record<string, import('./boardFederation').FedEntry>;
  /**
   * CH-5 B (chess, 11 Dec 2026): 'federation' — seeding by rating, the rating bands, the average rating of opponents and
   * TPR read the typed federation ratings (federation[team].rating) instead of the SportClan rating. Absent = SportClan's.
   */
  ratingSource?: 'federation';
  /** BG-11 B (board group, 11 Dec 2026): prizes per category and the confirmed winners (categoryPrizes.ts). Server-owned: kept as stored by an edit. */
  prizes?: import('./categoryPrizes').PrizeList;
  /** 4.13 · keep entries from the same club / state apart in the draw (the entry's club label). */
  separateClubs?: boolean;
  /** 4.14 · who may play: gender, an age limit on the start date, a rating band in the sport. Absent = open. */
  category?: Category;
  /**
   * Phase 5 security SEC-W-3 (S-5): when an organiser's check (add / paste preview / entry check) first ran the age or
   * birth-date limits against a player whose date of birth is private. From then on — as once the first entry exists —
   * the age, birth-date and gender limits can't change. Server-owned: no client sends it; kept as stored by an edit.
   */
  eligibilityLockedAt?: string;
  /**
   * SEC-W-3b (audit B1, 13 Dec 2026): the date ages are counted on, frozen with the limits ('YYYY-MM-DD'). Stamped when
   * the limits lock (or, at the latest, when the start date is moved after they locked), so moving the start date a
   * day at a time no longer moves the age limit. Server-owned: no client sends it; kept as stored by an edit.
   */
  eligibilityAgeOn?: string;
  /** 4.15 · a Swiss (chess): how many rounds; `paired` is the last round the server paired (it writes that, not the app). */
  /**
   * BUILD 4.15 · a Swiss's rounds; `paired` is the server's bookkeeping.
   * Stage 12 · CH2 (FIDE): `check` — the arbiter checks (and can swap) each
   * round before it's published; `lateEntry` — a late entrant's missed rounds
   * score nothing (FIDE's default) or half a point. Server-kept: `tpn` (the
   * pairing numbers fixed at the draw), `requests` (byes asked for, by entry
   * and round: 'half', 'zero', 'absent'), `draft` (a round waiting to be published).
   * Stage 12 follow-up: `askUntil` — players may ask for a bye for a round up to
   * this one (the organiser's choice; unset: any round not yet paired; 0: they can't ask).
   */
  swiss?: {
    rounds: number; paired?: number; check?: boolean; lateEntry?: 'zero' | 'half'; askUntil?: number;
    tpn?: string[]; requests?: Record<string, Record<string, 'half' | 'zero' | 'absent'>>;
    draft?: { round: number; pairs: Array<{ white: string; black: string }>; bye: string | null };
    /**
     * Stage 13 · CR9: after the last round the top `knockout` (2 or more) of the
     * table play a knockout (seeded 1 v N…) whose final crowns the champion
     * (a Polish international: 7 rounds, top 8 to the finals). `koDrawn` is the
     * server's: the knockout has been drawn.
     */
    knockout?: number; koDrawn?: boolean;
    /**
     * Board audit round 2 (the A2 race) · the server's: a new token each time a result correction is being saved. A pairing
     * (the next round, a draft, Publish, the knockout) lands only on the fence it read with the table, so a round is never
     * paired from a result that a correction is replacing at that moment (the correction asks about it instead).
     */
    fence?: string;
  };
  /** Cricket gap 6 (5 Oct 2026) · the walkover rule, shown to teams: a team not ready this many minutes after its start time loses by walkover (5–60). */
  graceMinutes?: number;
  /** …or one that can't field this many players (2–15). */
  minPlayers?: number;
  /** Cricket gap 9 · a tied knockout with no (more) super over possible goes to the higher seed / group finisher ('seed', the default when absent), more boundaries, or a toss. */
  tieFallback?: 'seed' | 'boundaries' | 'toss';
  /**
   * P2C-27 (Dipak, 3 Dec 2026: A) · cricket: a league / round robin / group match that ends level goes to a super over
   * ('super_over'; the winner and loser get the points' super-over win / loss — blank = a win / loss), NRR from the main
   * match only. Absent = a tie (each side the tie points), as before. Fixed once results are in.
   */
  tiedMatch?: 'super_over';
  /**
   * Badminton gap 6 · BWF GCR: when a player withdraws or retires during the
   * group stage, all their group results are deleted ('delete'). Absent or
   * 'keep' = the results they played stand for their opponents (as before).
   * P2C-22 (Dipak, 1 Dec 2026) · 'halfway' = the ICC rule: an entry that
   * withdrew having played fewer than half its table matches has every result
   * deleted; half or more, they stand (see `deletedWithdrawn`).
   */
  withdrawnResults?: 'delete' | 'keep' | 'halfway';
  /** P2C-21 · replacement teams (written by their own endpoint, kept as stored): `out` withdrew, `in` took its `fixtures` remaining fixtures. */
  replacements?: Replacement[];
  /** P2C-12 · the organiser's points added / deducted (written by their own endpoint, kept as stored). */
  pointAdjustments?: PointAdjustment[];
  /** FB-6 · bans the organiser lifted or reduced (written by their own endpoint, kept as stored). */
  banChanges?: BanChange[];
  /** P2C-13 (Dipak, 1 Dec 2026) · play-offs after a league: 'ipl' = the top 4 play Qualifier 1 (1 v 2), the
   *  Eliminator (3 v 4), Qualifier 2 (Q1's loser v the Eliminator's winner) and the Final. `drawn` is the server's. */
  playoffs?: { kind: 'ipl'; drawn?: boolean };
  /** P2C-5 · postponed (server's): the days moved so far, why, when — the banner shows until the new start. */
  postponed?: { days: number; reason?: string | null; at?: string };
  /** P2C-17 (Dipak, 1 Dec 2026: A) · where captains pay the entry fee: the organiser's UPI ID (and the name it shows). */
  /** P2C-17 (Dipak: "a UPI ID and/or a QR image"; audit A4): an ID, a QR image (an uploaded picture's address), or both. */
  upi?: { vpa?: string; payee?: string | null; qr?: string | null };
  /** P2C-19 (Dipak, 1 Dec 2026: A) · "Watch live": the tournament's stream link, and a match's own (written by its endpoint). */
  watch?: { url?: string | null; matches?: Record<string, string> };
  /** Stage 8 · F7: awards the organiser gives (any number): best player, best keeper… */
  awards?: PickedAward[];
  /** Stage 8 · F8: teams still level after every tie-break, in the order a draw of lots put them (by group label, '' for one table). */
  lots?: Record<string, string[]>;
  /** Q31 (Dipak chose B): decider matches for two teams level on every tie-break — a match outside the
   *  tables and brackets (tournament_id null) whose winner goes first in that group's draw-of-lots order.
   *  `applied` = the winner already written into `lots`; `closed` = a draw by hand took over. */
  deciders?: Decider[];
  /** Stage 8: groups → knockout — how many best next-placed teams go through besides the top `qualifiers_per_group` (null: as many as fill the byes). */
  bestNext?: number;
  /**
   * Stage 10 · TT2 · groups → knockout: the top seeds go straight into the
   * knockout and skip the groups (TTFI / MSTTA: 8 seeds, 16 above 60 entries).
   * Blank or 0: everyone plays the groups. No top.
   */
  directSeeds?: number;
  /** Stage 8 · F5: bans from cards (team sports with cards). */
  discipline?: DisciplineRules;
  /** Stage 8 · F3: squads — an optional most players a squad (no app top), and when squads lock for captains. */
  squad?: SquadRules;
  /**
   * Stage 9 · T13: a full event puts new entries on a waitlist, in order (the
   * default); false = it refuses them, as before. A withdrawal or a bigger draw
   * moves the first one up.
   */
  waitlist?: boolean;
  /**
   * Stage 9 · T7 · this event is a qualifying draw for a main event of the same
   * tournament: its draw stops after `rounds` rounds, and each last-round winner
   * goes into the main draw as a qualifier ("Q"). Any knockout sport.
   */
  qualifying?: { into: string; rounds: number };
  /**
   * Stage 9 · T8 · this event is a consolation draw of a main event of the same
   * tournament, filled with its first-round losers ('first_round') or each
   * player's first-match losers ('first_match' — a bye's winner who loses next).
   */
  consolation?: { from: string; kind: 'first_round' | 'first_match' };
  /** Stage 9 · T16 · a ladder: how far up a challenge reaches (null: anyone), and how a win moves. */
  ladder?: LadderSettings;
  /** Stage 9 · T16 · a box league: box size, who goes up and down; `round` is the server's own count. */
  box?: BoxSettings;
};

/** Stage 9 · T13: does a full event take entries onto its waitlist (on unless the organiser turned it off)? */
export function waitlistOn(t: { settings?: unknown } | null | undefined): boolean {
  return settingsOf(t).waitlist !== false;
}

/** Stage 8 · F3: 'draw' (the default) locks squads when the fixtures are made; 'deadline' at the entries deadline; 'manual' when the organiser says (lockedAt); 'never'. The organiser can always change a squad. */
export type SquadRules = { size?: number | null; lock?: 'draw' | 'deadline' | 'manual' | 'never'; lockedAt?: string | null };

/** Stage 8 · F7: one award the organiser gives — to a person (account or name) and/or a team. */
export type PickedAward = { title: string; user_id?: string | null; name?: string | null; team_id?: string | null };
/** Stage 8 · F5: N yellows across the tournament = a ban of M matches; a red = R matches; yellows wiped after the group stage if set. */
export type DisciplineRules = { yellowsForBan?: number | null; banMatches?: number; redBanMatches?: number; resetAfterGroups?: boolean };
/**
 * FB-6 A (Dipak, 4 Dec 2026) · the organiser lifts a ban, or reduces it to fewer matches, with a reason everyone sees.
 * `ban_key` names the ban (its player and the match it came in); `name` / `team_id` / `ban_reason` / `length` are
 * kept as they were when it was changed (for the list and the history). Written by its own endpoint, kept as stored.
 */
export type BanChange = { id: string; ban_key: string; kind: 'lift' | 'reduce'; matches?: number; reason: string; at: string; by: string; team_id: string; name: string; ban_reason: string; length: number };

/** FB-6 · why a lift / reduce can't be saved (`length` = the matches the cards gave), else null. */
export function banChangeRefusal(kind: unknown, matches: unknown, reason: unknown, length: number): string | null {
  if (kind !== 'lift' && kind !== 'reduce') return 'Lift the ban or reduce it.';
  if (kind === 'reduce') {
    if (length <= 1) return 'A one-match ban can only be lifted.';
    if (typeof matches !== 'number' || !Number.isInteger(matches) || matches < 1 || matches >= length) return `Reduce it to fewer matches than ${length} (at least 1).`;
  }
  if (typeof reason !== 'string' || reason.trim().length < 3) return 'Say why (a few words everyone will see).';
  if (reason.trim().length > 300) return 'Keep the reason under 300 characters.';
  return null;
}
export const AWARD_TITLE_MAX = 60;

export const GRACE_MINUTES: [number, number] = [1, Number.MAX_SAFE_INTEGER]; // Stage 13 · CR3: no top
export const MIN_PLAYERS: [number, number] = [1, Number.MAX_SAFE_INTEGER]; // Stage 13 · CR3: no top

/** Oct 2026 (Dipak): a Swiss has at least 2 rounds and at most one fewer than its players (no fixed top). */
export const SWISS_MIN_ROUNDS = 2;

/**
 * Audit #63: the most Swiss rounds `players` can play without meeting twice.
 * An even field: one fewer than the players. An odd field: as many as the
 * players — each round one sits out with a bye (5 players → 5 rounds).
 */
export function swissMaxRounds(players: number): number {
  return players % 2 === 1 ? players : players - 1;
}

/** Why these rounds don't suit a Swiss of `players` (unknown: only the minimum), or null. */
export function swissRoundsProblem(rounds: unknown, players?: number | null): string | null {
  if (!(typeof rounds === 'number' && Number.isInteger(rounds) && rounds >= SWISS_MIN_ROUNDS)) return `A Swiss has at least ${SWISS_MIN_ROUNDS} rounds.`;
  if (players != null && Number.isFinite(players) && players >= 3 && rounds > swissMaxRounds(players)) return `${players} players can play at most ${swissMaxRounds(players)} Swiss rounds without meeting twice.`;
  return null;
}

/** Why a new Swiss can't be created (chess only, with its rounds), or null. */
/** Stage 9 · T16: ladders and box leagues are for the one-on-one and pair sports. */
export function ladderCreateRefusal(sport: string | null | undefined, format: string | null | undefined): Refusal | null {
  if (format !== 'ladder' && format !== 'box') return null;
  if (!(LADDER_SPORTS as readonly string[]).includes(sportKeyOf(sport))) return refuse(`${format === 'ladder' ? 'Ladders' : 'Box leagues'} are for badminton, tennis, table tennis, pickleball, chess and carrom.`);
  return null;
}

/**
 * Stage 12 · CH5 · who may run a Swiss: the board games (chess, carrom), and a
 * team event of team ties in any tie sport (a team Swiss — the Olympiad's way).
 * Football's Swiss stays off (F18, Dipak's call).
 */
export const SWISS_SPORTS: readonly string[] = ['chess', 'carrom'];
export const TEAM_SWISS_SPORTS: readonly string[] = ['badminton', 'tennis', 'tabletennis', 'pickleball'];
export function swissAllowed(sport: string | null | undefined, ctx: { entryKind?: string | null; ties?: boolean } = {}): boolean {
  const k = sportKeyOf(sport);
  return SWISS_SPORTS.includes(k) || (TEAM_SWISS_SPORTS.includes(k) && ctx.entryKind === 'team' && ctx.ties === true);
}
export function swissCreateRefusal(sport: string | null | undefined, settings: unknown, ctx: { entryKind?: string | null; ties?: boolean } = {}): Refusal | null {
  if (!swissAllowed(sport, ctx)) return refuse('A Swiss is for chess and carrom, and for team events of team ties (badminton, tennis, table tennis, pickleball).');
  const sw = settings && typeof settings === 'object' ? (settings as { swiss?: unknown }).swiss : null;
  if (!sw) return refuse('A Swiss needs its number of rounds.');
  return null;
}
/** A sensible number of rounds for a field: enough to separate a winner (log₂ N, rounded up), plus one. */
export const swissRoundsFor = (teams: number): number => Math.min(Math.max(SWISS_MIN_ROUNDS, teams - 1), Math.max(SWISS_MIN_ROUNDS, Math.ceil(Math.log2(Math.max(2, teams))) + 1));

// ── 4.14 · categories ────────────────────────────────────────────────────────

export type Category = {
  /** men / women: every player; mixed: at least one man and one woman. */
  gender?: 'men' | 'women' | 'mixed' | null;
  /** Under this age on the start date (U-14 → 14). */
  underAge?: number | null;
  /** At least this age on the start date (veterans 40+ → 40). */
  minAge?: number | null;
  /** Rating in the sport at most / at least this. */
  maxRating?: number | null;
  minRating?: number | null;
  /**
   * Badminton 7.11 · how age is counted: 'year' = the age a player turns in the
   * tournament's year (age on 31 Dec — BAI's birth-year cut-off: U-15 is "born
   * on or after 1 Jan of year − 14"). Absent = the age on the start date (as before).
   */
  ageBasis?: 'year' | null;
  /**
   * Stage 9 · T12 · a doubles pair's ages add up to at least this (club doubles
   * "90+", "100+", "110+"), counted the same way as the ages above. Any doubles
   * or pair sport; checked when the pair forms.
   */
  pairAgeMin?: number | null;
  /**
   * Stage 9 · T12 · amateurs only: whoever enters declares nobody in the entry is
   * a coach, an ex-professional or a marker (the organiser can still refuse an entry).
   */
  amateurOnly?: boolean | null;
  /**
   * Stage 14 · VB11 · co-ed play: at least this many women on court / on the
   * pitch (a team's starters), checked on each match's line-up. Any team sport;
   * not a men's or women's event.
   */
  minWomen?: number | null;
  /**
   * Stage 12 · CH10 · the circulars' own words: "born on or after 1 Jan 2017"
   * (an under-age group) and "born on or before 31 Dec 1970" (veterans), as
   * 'YYYY-MM-DD'. When set, the date decides (the under-age / minimum age stays
   * as the group's name); every sport.
   */
  bornFrom?: string | null;
  bornTo?: string | null;
  /**
   * PB-10 A (Dipak, 4 Dec 2026) · the event's skill level in the players' own
   * words ("3.5", "4.0+", "Beginner"): players choose their own level; nothing
   * checks it (SportClan's rating is on another scale). Free text, trimmed.
   */
  skillLabel?: string | null;
};

/** PB-10: a skill label is short text (a text length, not a count). */
export const SKILL_LABEL_MAX = 40;

/** Stage 12 · CH10: a 'YYYY-MM-DD' that is a real date. */
export const isIsoDate = (x: unknown): x is string => {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(`${x}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x;
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "1 Jan 2017". */
export const dateWords = (iso: string): string => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ''} ${iso.slice(0, 4)}`;
/**
 * Stage 12 · CH10 · the AICF-style dates for an age group in a tournament
 * starting `start` ('YYYY-MM-DD'): U-N = born on or after 1 Jan (year − N);
 * N+ = born on or before 31 Dec (year − N).
 */
export function circularDates(start: string, g: { underAge?: number | null; minAge?: number | null }): { bornFrom?: string; bornTo?: string } {
  const y = Number(start.slice(0, 4));
  if (!y) return {};
  if (g.underAge != null) return { bornFrom: `${y - g.underAge}-01-01` };
  if (g.minAge != null) return { bornTo: `${y - g.minAge}-12-31` };
  return {};
}

/** Stage 9 · T12: a pair's combined age, 1 or more (Stage 13 · CR3: no top). */
export const PAIR_AGE_MIN: [number, number] = [1, Number.MAX_SAFE_INTEGER]; // Stage 13 · CR3: no top

const isInt = (x: unknown, lo: number, hi: number) => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;

/**
 * N-R7-S136: where a co-ed event's women rule counts, in the sport's own words
 * (as the app's womenOnLabel, N-R7-S60): football and hockey play on a pitch,
 * the court sports (and no sport given) on court.
 */
const WOMEN_AREA: Record<string, string> = { football: 'pitch', hockey: 'pitch', cricket: 'ground', tabletennis: 'table', chess: 'board', carrom: 'board' };
export function womenOnWhere(sport?: string | null): string {
  const area = WOMEN_AREA[sportKeyOf(sport)];
  return area ? `on the ${area}` : 'on court';
}
const womenOnName = (sport?: string | null) => `Women ${womenOnWhere(sport)}`;

export function categoryRefusal(c: unknown, sport?: string | null): Refusal | null {
  if (c === undefined || c === null) return null;
  if (typeof c !== 'object' || Array.isArray(c)) return refuse('A category must be an object.');
  const o = c as Record<string, unknown>;
  const unknown = Object.keys(o).find((k) => !['gender', 'underAge', 'minAge', 'maxRating', 'minRating', 'ageBasis', 'pairAgeMin', 'amateurOnly', 'bornFrom', 'bornTo', 'minWomen', 'skillLabel'].includes(k));
  if (unknown) return refuse(`“${unknown}” isn’t part of a category.`);
  if (o.ageBasis != null && o.ageBasis !== 'year') return refuse('Ages are on the start date, or by birth year.');
  if (o.gender != null && !['men', 'women', 'mixed'].includes(o.gender as string)) return refuse('A category is men’s, women’s, mixed or open.');
  // Stage 13 · CR3 (Dipak): no tops on ages or ratings.
  if (o.underAge != null && !isInt(o.underAge, 1, Number.MAX_SAFE_INTEGER)) return refuse('An under-age limit is a whole number of years.');
  if (o.minAge != null && !isInt(o.minAge, 1, Number.MAX_SAFE_INTEGER)) return refuse('A minimum age is a whole number of years.');
  if (o.underAge != null && o.minAge != null) return refuse('A category is an under-age limit or a minimum age, not both.');
  if (o.maxRating != null && !isInt(o.maxRating, 0, Number.MAX_SAFE_INTEGER)) return refuse('A rating limit is a whole number.');
  if (o.minRating != null && !isInt(o.minRating, 0, Number.MAX_SAFE_INTEGER)) return refuse('A rating limit is a whole number.');
  if (o.maxRating != null && o.minRating != null && (o.minRating as number) > (o.maxRating as number)) return refuse('The lowest rating can’t be above the highest.');
  if (o.pairAgeMin != null && !isInt(o.pairAgeMin, PAIR_AGE_MIN[0], PAIR_AGE_MIN[1])) return refuse('A pair’s combined age is a whole number of years.'); // Stage 9 · T12
  if (o.amateurOnly != null && typeof o.amateurOnly !== 'boolean') return refuse('Amateurs only is on or off.');
  // Stage 14 · VB11: women on court — a whole number, 1 or more (no top); not in a men's or women's event.
  if (o.minWomen != null && !isInt(o.minWomen, 1, Number.MAX_SAFE_INTEGER)) return refuse(`${womenOnName(sport)} is a whole number, 1 or more.`);
  if (o.minWomen != null && (o.gender === 'men' || o.gender === 'women')) return refuse(`${womenOnName(sport)} is for an open or mixed event.`);
  // Stage 12 · CH10.
  if (o.bornFrom != null && !isIsoDate(o.bornFrom)) return refuse('“Born on or after” is a date (YYYY-MM-DD).');
  if (o.bornTo != null && !isIsoDate(o.bornTo)) return refuse('“Born on or before” is a date (YYYY-MM-DD).');
  if (o.bornFrom != null && o.bornTo != null && (o.bornFrom as string) > (o.bornTo as string)) return refuse('“Born on or after” can’t be later than “born on or before”.');
  // PB-10: the skill label — text, up to SKILL_LABEL_MAX characters once trimmed (blank = none).
  if (o.skillLabel != null && (typeof o.skillLabel !== 'string' || o.skillLabel.trim().length > SKILL_LABEL_MAX)) return refuse(`A skill level is a short label (up to ${SKILL_LABEL_MAX} characters), such as 3.5 or Beginner.`);
  return null;
}

/** The category kept, without empty parts; null when nothing's set (open). */
export function storedCategory(c: Record<string, any> | null | undefined): Category | null {
  if (!c) return null;
  const out: Category = {};
  for (const k of ['gender', 'underAge', 'minAge', 'maxRating', 'minRating', 'pairAgeMin', 'minWomen'] as const) if (c[k] != null) (out as Record<string, unknown>)[k] = c[k]; // Stage 14 · VB11: minWomen
  if (c.amateurOnly === true) out.amateurOnly = true; // Stage 9 · T12
  if (c.bornFrom) out.bornFrom = c.bornFrom; // Stage 12 · CH10
  if (c.bornTo) out.bornTo = c.bornTo;
  if (typeof c.skillLabel === 'string' && c.skillLabel.trim()) out.skillLabel = c.skillLabel.trim().replace(/\s+/g, ' '); // PB-10
  // 7.11: by birth year — only meaningful with an age limit (Stage 9 · T12: or a pair's combined age).
  if (c.ageBasis === 'year' && (out.underAge != null || out.minAge != null || out.pairAgeMin != null)) out.ageBasis = 'year';
  return Object.keys(out).length ? out : null;
}

/** "Women’s · Under 19 · Rated up to 1600", or null for open. */
export function categoryLabel(c: Category | null | undefined, sport?: string | null): string | null {
  if (!c) return null;
  const parts: string[] = [];
  if (c.gender) parts.push(c.gender === 'men' ? 'Men’s' : c.gender === 'women' ? 'Women’s' : 'Mixed');
  if (c.skillLabel) parts.push(`Skill level ${c.skillLabel}`); // PB-10: self-declared
  // Stage 12 · CH10: a birth date decides when set ("Under 9 · born on or after 1 Jan 2017").
  if (c.underAge != null) parts.push(`Under ${c.underAge}${c.ageBasis === 'year' && !c.bornFrom ? ' (by birth year)' : ''}`);
  if (c.minAge != null) parts.push(`${c.minAge} and over${c.ageBasis === 'year' && !c.bornTo ? ' (by birth year)' : ''}`);
  if (c.bornFrom) parts.push(`born on or after ${dateWords(c.bornFrom)}`);
  if (c.bornTo) parts.push(`born on or before ${dateWords(c.bornTo)}`);
  if (c.minRating != null && c.maxRating != null) parts.push(`Rated ${c.minRating}–${c.maxRating}`);
  else if (c.maxRating != null) parts.push(`Rated up to ${c.maxRating}`);
  else if (c.minRating != null) parts.push(`Rated ${c.minRating} and up`);
  // Stage 9 · T12.
  if (c.pairAgeMin != null) parts.push(`Pairs ${c.pairAgeMin}+ combined${c.ageBasis === 'year' && c.underAge == null && c.minAge == null ? ' (by birth year)' : ''}`);
  if (c.amateurOnly) parts.push('Amateurs only');
  if (c.minWomen != null) parts.push(`At least ${c.minWomen} ${c.minWomen === 1 ? 'woman' : 'women'} ${womenOnWhere(sport)}`); // Stage 14 · VB11; N-R7-S136: the sport's own words
  return parts.length ? parts.join(' · ') : null;
}

/** `dobPrivate`: the player's date of birth isn't shown on their profile (SEC-W-3: an age refusal names no rule).
 *  `ageUnchecked` (SEC-W-3b, audit B1): a private birth date that isn't this check's to read — someone else's, not yet
 *  confirmed by its owner — so the age, birth-date and pair-age parts skip them (they confirm they fit themselves). */
export type CategoryPlayer = { name: string; gender?: string | null; dob?: string | null; rating?: number | null;
  /** BG-F1: which rating `rating` is, named beside it in a band's refusal ("rapid"); left out, the words are as before. */
  ratingAt?: string | null; dobPrivate?: boolean; ageUnchecked?: boolean };

/**
 * Phase 5 security SEC-W-3 (S-5, Dipak 12 Dec 2026): who may play by age, birth date or gender. These parts of a
 * category lock once an entry exists (or an organiser's check has run them against a private date of birth), so an
 * organiser can't move the limit a day at a time and read a stranger's birth date from yes / no.
 */
export const ELIGIBILITY_KEYS = ['gender', 'underAge', 'minAge', 'ageBasis', 'bornFrom', 'bornTo', 'pairAgeMin'] as const;
export function eligibilityChanged(before: Category | null | undefined, after: Category | null | undefined): boolean {
  const b = storedCategory((before ?? null) as Record<string, unknown> | null) ?? {};
  const a = storedCategory((after ?? null) as Record<string, unknown> | null) ?? {};
  return ELIGIBILITY_KEYS.some((k) => ((b as Record<string, unknown>)[k] ?? null) !== ((a as Record<string, unknown>)[k] ?? null));
}
/** The category has an age or birth-date limit (what a private date of birth is checked against). */
export function hasAgeRule(c: Category | null | undefined): boolean {
  return !!c && (c.underAge != null || c.minAge != null || !!c.bornFrom || !!c.bornTo || c.pairAgeMin != null);
}
export const ELIGIBILITY_LOCKED = {
  error: 'Players have entered (or been checked against it), so who can play — age, birth dates and gender — can’t change now. Make a new event for a different age group.',
  code: 'ELIGIBILITY_LOCKED',
} as const;
/** SEC-W-3: an age refusal for a player whose date of birth is private names no rule. */
export const doesntMeetRules = (name: string) => `${name} doesn’t meet this event’s rules.`;

/** SEC-W-3b (audit B1): the day ages are counted on — frozen with the limits, else the start date, else today. */
export function ageReferenceDate(t: { start_date?: string | null; settings?: unknown } | null | undefined): Date {
  const frozen = settingsOf(t).eligibilityAgeOn;
  if (frozen && Number.isFinite(Date.parse(frozen))) return new Date(frozen);
  const sd = t?.start_date;
  return sd && Number.isFinite(Date.parse(sd)) ? new Date(sd) : new Date();
}
/** SEC-W-3b: what the frozen reference date is stamped as ('YYYY-MM-DD'). */
export function ageReferenceYmd(t: { start_date?: string | null; settings?: unknown } | null | undefined): string {
  return ageReferenceDate(t).toISOString().slice(0, 10);
}

/**
 * SEC-W-3b (audit B1, 13 Dec 2026): an organiser's or another player's check never reads a verdict off someone else's
 * private birth date. Such a player is asked to confirm they fit (an 'eligibility' invitation); the one acting sees
 * this — the same words whatever the birth dates are.
 */
export function confirmFitWords(names: string[]): string {
  const who = names.length <= 1 ? (names[0] ?? 'The player') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  // re-audit round 10 N10-5: neutral — no claim the birth date is private (toward a blocked viewer, or an unknown account
  // in a pasted list, a shown date is "private" only to this one asker)
  return `Sent — ${who} ${names.length > 1 ? 'confirm' : 'confirms'} they fit this event. They check it themselves.`;
}

/** Full years on `on` (a date), from a 'YYYY-MM-DD' birth date. */
export function ageOn(dob: string, on: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob);
  if (!m) return null;
  let age = on.getUTCFullYear() - Number(m[1]);
  const md = (on.getUTCMonth() + 1) * 100 + on.getUTCDate();
  if (md < Number(m[2]) * 100 + Number(m[3])) age -= 1;
  return age;
}

/** 7.11 · the age a player turns in `on`'s year (their age on 31 December): BAI's birth-year cut-off. */
export function ageInYear(dob: string, on: Date): number | null {
  const m = /^(\d{4})-/.exec(dob);
  return m ? on.getUTCFullYear() - Number(m[1]) : null;
}

/** "Tara’s", "Kings’" — as the app's possessive(); this file takes no imports. */
const poss = (n: string) => n + (/s$/i.test(n.trim()) ? '’' : '’s');

/**
 * Stage 14 · VB11 · why a side's starters break the women-on-court rule, or
 * null. A player whose profile doesn't give a gender isn't counted as a woman.
 */
export function womenOnCourtProblem(c: Category | null | undefined, starters: Array<{ gender?: string | null }>, teamName: string, sport?: string | null): string | null {
  if (!c?.minWomen || starters.length === 0) return null;
  const women = starters.filter((p) => p.gender === 'female').length;
  if (women >= c.minWomen) return null;
  const unknown = starters.filter((p) => p.gender !== 'male' && p.gender !== 'female').length;
  return `${teamName} have ${women} ${women === 1 ? 'woman' : 'women'} starting — this event needs at least ${c.minWomen} ${womenOnWhere(sport)}.${unknown ? ` ${unknown === 1 ? 'One profile doesn’t' : `${unknown} profiles don’t`} list a gender, so ${unknown === 1 ? 'it isn’t' : 'they aren’t'} counted.` : ''}`;
}

/** Why this team's players don't fit the category (naming one), or null. */
/** CH-5 B: the tournament seeds, bands and averages by the typed federation ratings. */
export function usesFedRatings(t: { settings?: unknown } | null | undefined): boolean {
  return settingsOf(t).ratingSource === 'federation';
}

/**
 * CH-5 B: the category an entry is held to when it enters. With typed federation ratings the rating band waits for
 * the typed rating (checked when it is typed, and again at the draw); age and gender are checked as before. Null when
 * nothing is left to check.
 */
export function entryCategory(c: Category | null | undefined, s: TournamentSettings | null | undefined): Category | null {
  if (!c) return null;
  if (s?.ratingSource !== 'federation' || (c.maxRating == null && c.minRating == null)) return c;
  const { maxRating: _x, minRating: _n, ...rest } = c;
  void _x; void _n;
  return Object.values(rest).some((v) => v != null) ? rest : null;
}

export function categoryProblem(c: Category | null | undefined, players: CategoryPlayer[], on: Date): string | null {
  if (!c) return null;
  for (const p of players) {
    if (c.gender === 'men' || c.gender === 'women') {
      const want = c.gender === 'men' ? 'male' : 'female';
      // 1 Oct 2026: no pronouns — the profile hasn't said, so neither do we.
      if (p.gender !== 'male' && p.gender !== 'female') return `${poss(p.name)} profile doesn’t list their gender as ${c.gender === 'men' ? 'man' : 'woman'}. Add it to the profile first.`;
      if (p.gender !== want) return `This is a ${c.gender === 'men' ? 'men’s' : 'women’s'} event, and ${p.name} can’t play in it.`;
    }
    // Stage 12 · CH10: a birth-date limit decides on its own. SEC-W-3b: not for a private birth date that isn't ours to read.
    if ((c.bornFrom || c.bornTo) && !p.ageUnchecked) {
      const dob = p.dob && isIsoDate(p.dob.slice(0, 10)) ? p.dob.slice(0, 10) : null;
      if (!dob) return `${poss(p.name)} profile doesn’t list their date of birth, and this event has an age limit. Add it to the profile first.`;
      // Q15 (Dipak, 21 Nov 2026, N-R3B-1): the organiser sees the player's name only — never their
      // birth date (it may be private) or their age; the event's own limit is named instead.
      if (c.bornFrom && dob < c.bornFrom) return p.dobPrivate ? doesntMeetRules(p.name) : `This event is for players born on or after ${dateWords(c.bornFrom)}, and ${p.name} is over the age limit.`;
      if (c.bornTo && dob > c.bornTo) return p.dobPrivate ? doesntMeetRules(p.name) : `This event is for players born on or before ${dateWords(c.bornTo)}, and ${p.name} is under the age limit.`;
    }
    if (((c.underAge != null && !c.bornFrom) || (c.minAge != null && !c.bornTo)) && !p.ageUnchecked) {
      // 7.11: by birth year, the age a player turns in the start date's year.
      const byYear = c.ageBasis === 'year';
      const age = p.dob ? (byYear ? ageInYear(p.dob, on) : ageOn(p.dob, on)) : null;
      if (age == null) return `${poss(p.name)} profile doesn’t list their date of birth, and this event has an age limit. Add it to the profile first.`;
      const year = on.getUTCFullYear();
      // N-R7-S123: the start date in day-month-year, as the born-on-or-after refusal names its dates.
      const onWords = dateWords(on.toISOString().slice(0, 10));
      if (c.underAge != null && !c.bornFrom && age >= c.underAge) {
        if (p.dobPrivate) return doesntMeetRules(p.name);
        return byYear ? `This is an under-${c.underAge} event by birth year (born ${year - c.underAge + 1} or later), and ${p.name} is over the age limit.`
          : `This is an under-${c.underAge} event (age on the start date, ${onWords}), and ${p.name} is over the age limit.`;
      }
      if (c.minAge != null && !c.bornTo && age < c.minAge) {
        if (p.dobPrivate) return doesntMeetRules(p.name);
        return byYear ? `This event is for ${c.minAge} and over by birth year (born ${year - c.minAge} or earlier), and ${p.name} is under the age limit.`
          : `This event is for ${c.minAge} and over (age on the start date, ${onWords}), and ${p.name} is under the age limit.`;
      }
    }
    const at = p.ratingAt ? ` (${p.ratingAt})` : ''; // BG-F1: a chess band names the speed it judged
    if (c.maxRating != null && p.rating != null && p.rating > c.maxRating) return `This event is for players rated up to ${c.maxRating}, and ${p.name} is rated ${Math.round(p.rating)}${at}.`;
    if (c.minRating != null && (p.rating == null || p.rating < c.minRating)) {
      return p.rating == null ? `${p.name} has no rating in this sport yet (this event is for ${c.minRating} and up).` : `This event is for players rated ${c.minRating} and up, and ${p.name} is rated ${Math.round(p.rating)}${at}.`;
    }
  }
  if (c.gender === 'mixed' && players.length > 1) {
    const g = new Set(players.map((p) => p.gender));
    // N-R7-S75: a profile with no gender says so (as the men's and women's events do), not the general words.
    const unknown = players.find((p) => p.gender !== 'male' && p.gender !== 'female');
    if ((!g.has('male') || !g.has('female')) && unknown) return `${poss(unknown.name)} profile doesn’t list their gender, and this is a mixed event (one man and one woman). Add it to the profile first.`;
    if (!g.has('male') || !g.has('female')) return 'A mixed event needs at least one man and one woman on the team.';
  }
  // Stage 9 · T12: a pair's combined age (two players; a bigger team is checked per rubber).
  if (c.pairAgeMin != null && players.length === 2 && !players.some((p) => p.ageUnchecked)) {
    const byYear = c.ageBasis === 'year';
    const ages = players.map((p) => (p.dob ? (byYear ? ageInYear(p.dob, on) : ageOn(p.dob, on)) : null));
    const missing = players.find((_, i) => ages[i] == null);
    if (missing) return `${poss(missing.name)} profile doesn’t list their date of birth, and this event is for pairs ${c.pairAgeMin}+ combined. Add it to the profile first.`;
    const sum = (ages[0] as number) + (ages[1] as number);
    if (sum < c.pairAgeMin && players.some((p) => p.dobPrivate)) return `${players[0]!.name} and ${players[1]!.name} don’t meet this event’s rules.`;
    if (sum < c.pairAgeMin) return `This event is for pairs ${c.pairAgeMin}+ combined${byYear ? ' (by birth year)' : ''}, and ${players[0]!.name} and ${players[1]!.name} are under it together.`; // Q15: no ages
  }
  return null;
}

/**
 * Stage 9 · T12 · an "amateurs only" event: why this entry can't be made
 * without the declaration (null when it's made, or not asked for).
 */
export function amateurDeclarationRefusal(c: Category | null | undefined, declared: unknown): Refusal | null {
  if (!c?.amateurOnly || declared === true) return null;
  return { error: 'This event is for amateurs: confirm nobody in your entry is a coach, an ex-professional or a marker.', code: 'DECLARATION' };
}

export const CLUB_MAX = 60;

export type EntryMode = 'approval' | 'open';

export const REST_MAX = Number.MAX_SAFE_INTEGER; // Stage 13 · CR3: no top

// ── 4.8 · walkover score ─────────────────────────────────────────────────────

/** Sports whose walkover is a number of goals / points; the others (bar cricket) score a straight win. */
export const WALKOVER_NUMBER_SPORTS = new Set(['football', 'hockey', 'basketball']);
/** Cricket has no walkover score — the win's points are the result. */
export const walkoverScoreOffered = (sport: string | null | undefined): boolean => sportKeyOf(sport) !== 'cricket';
export const WALKOVER_MAX = Number.MAX_SAFE_INTEGER; // Stage 13 · CR3: no top

/**
 * The usual walkover for a new tournament: basketball 20–0 (FIBA), table tennis / volleyball / chess a straight win (ITTF 3–0, FIVB 3–0, a forfeit 1–0).
 * TN-6 (Dipak, 4 Dec 2026: A): tennis too — the sets a win needs (2–0 in a best of 3), no games counted; the organiser can change or clear it.
 * Football keeps its match rules (3–0 / 5–0).
 * AS-9 A for carrom (Dipak, 12 Dec 2026): carrom too — the games a win needs, each game at the target to 0 (25–0, 25–0); new tournaments only (the create form's start), the organiser can change it.
 */
export function walkoverPresetFor(sport: string | null | undefined): number | 'straight' | null {
  switch (sportKeyOf(sport)) {
    case 'basketball': return 20;
    case 'tabletennis': case 'volleyball': case 'chess': case 'tennis': case 'pickleball': case 'carrom': return 'straight'; // PB-7 A (pickleball, 5 Dec 2026) · AS-9 A (carrom, 12 Dec 2026)
    default: return null;
  }
}

export function walkoverRefusal(sport: string | null | undefined, w: unknown): Refusal | null {
  if (w === undefined || w === null) return null;
  const key = sportKeyOf(sport);
  if (!walkoverScoreOffered(key)) return refuse('A cricket walkover has no score — the win’s points are the result.');
  if (WALKOVER_NUMBER_SPORTS.has(key)) {
    if (!(typeof w === 'number' && Number.isInteger(w) && w >= 1 && w <= WALKOVER_MAX)) return refuse('A walkover’s score must be a whole number, 1 or more.');
    return null;
  }
  if (w !== 'straight') return refuse('A walkover here is a straight win or no score.');
  return null;
}

/** Settings fixed once any result stands (a table can't be re-scored under people). */
export const RESULT_KEYS = ['points', 'walkoverScore'] as const;

/** BD-7 (badminton, AD-32): 'rating' — by the entries' ratings in the sport at the draw (written down as seeds). */
export type SeedingMode = 'registration' | 'random' | 'manual' | 'rating';
export const SEEDING_MODES: readonly SeedingMode[] = ['registration', 'random', 'manual', 'rating'];

/**
 * Settings the draw is made from. They're fixed once it's made (the fixtures
 * already reflect them); the points and tie-breaks are fixed once a result is in.
 */
export const DRAW_KEYS = ['bestThirds', 'seeding', 'restMinutes', 'playDays', 'thirdPlace', 'separateClubs', 'category', 'swiss', 'directSeeds', 'doubleElim', 'playoffs'] as const; // P2C-13: play-offs too

/** Which draw setting an edit changes, if any (to refuse it once the draw is made). */
export function changedDrawKey(current: TournamentSettings, incoming: Record<string, unknown>, keys: readonly string[] = DRAW_KEYS): string | null {
  for (const k of keys) {
    if (!(k in incoming)) continue;
    // A Swiss's settings change only in their rounds (`paired` is the server's).
    const pick = (v: unknown) => (k === 'swiss' && v && typeof v === 'object' ? (v as { rounds?: unknown }).rounds ?? null
      : k === 'playoffs' && v && typeof v === 'object' ? (v as { kind?: unknown }).kind ?? null : v); // P2C-13: `drawn` is the server's
    const was = pick((current as Record<string, unknown>)[k] ?? null);
    const now = pick(incoming[k] ?? null);
    if (JSON.stringify(was) !== JSON.stringify(now)) return k;
  }
  return null;
}

export type Decider = { group: string; match_id: string; team_ids: string[]; applied?: string; closed?: boolean };

/** A tournament row's settings, or an empty v1 object. Never throws. */
export function settingsOf(t: { settings?: unknown } | null | undefined): TournamentSettings {
  const s = t?.settings;
  return (s && typeof s === 'object' && !Array.isArray(s) ? s : { v: 1 }) as TournamentSettings;
}

const KNOWN_KEYS = new Set(['v', 'tiedMatch', 'points', 'bestThirds', 'seeding', 'walkoverScore', 'restMinutes', 'playDays', 'entry', 'thirdPlace', 'separateClubs', 'category', 'swiss', 'graceMinutes', 'minPlayers', 'tieFallback', 'withdrawnResults', 'awards', 'lots', 'deciders', 'bestNext', 'discipline', 'squad', 'waitlist', 'qualifying', 'consolation', 'ladder', 'box', 'directSeeds', 'doubleElim', 'genderMarks', 'replacements', 'pointAdjustments', 'banChanges', 'playoffs', 'postponed', 'upi', 'watch', 'federation', 'ratingSource', 'prizes']); // BG-10: federation (kept as stored; written by its own endpoint) · Stage 14 follow-up: genderMarks (kept as stored; written by its own endpoint)

/** Why a settings object (whole, or a partial edit of one) can't be stored. */
export function settingsRefusal(sport: string | null | undefined, format: string | null | undefined, s: unknown): Refusal | null {
  if (s === undefined || s === null) return null;
  if (typeof s !== 'object' || Array.isArray(s)) return refuse('Tournament settings must be an object.');
  const o = s as Record<string, unknown>;
  const unknown = Object.keys(o).find((k) => !KNOWN_KEYS.has(k));
  if (unknown) return refuse(`“${unknown}” isn’t a tournament setting.`);
  if (o.v !== undefined && o.v !== 1) return refuse('Tournament settings version must be 1.');
  if (o.bestThirds != null) {
    if (typeof o.bestThirds !== 'boolean') return refuse('Best third places is on or off.');
    if (o.bestThirds && format !== 'groups_knockout') return refuse('Best third places are for groups → knockout.');
  }
  if (o.seeding != null && !SEEDING_MODES.includes(o.seeding as SeedingMode)) return refuse('Seeding is registration order, a random draw, manual seeds or by rating.');
  if (o.restMinutes != null && !(typeof o.restMinutes === 'number' && Number.isInteger(o.restMinutes) && o.restMinutes >= 0 && o.restMinutes <= REST_MAX)) {
    return refuse('Rest between a team’s matches must be a whole number of minutes.');
  }
  if (o.playDays != null && !(Array.isArray(o.playDays) && o.playDays.length >= 1 && o.playDays.length <= 7 && new Set(o.playDays).size === o.playDays.length && o.playDays.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))) {
    return refuse('Pick the days of the week the tournament plays on — at least one.');
  }
  if (o.entry != null && o.entry !== 'approval' && o.entry !== 'open') return refuse('Entry is open or by approval.');
  const whole = (v: unknown, [lo, hi]: [number, number]) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  // 0 clears a rule (an edit), like the rest.
  if (o.graceMinutes != null && o.graceMinutes !== 0 && !whole(o.graceMinutes, GRACE_MINUTES)) return refuse('The grace time must be a whole number of minutes.');
  if (o.tieFallback != null && o.tieFallback !== 'seed' && o.tieFallback !== 'boundaries' && o.tieFallback !== 'toss') return refuse('A tied knockout goes to the higher seed, more boundaries or a toss.');
  // P2C-27: a tied league match — a tie ('tie', stored as nothing) or a super over (cricket's table formats)
  if (o.tiedMatch != null && o.tiedMatch !== 'tie' && o.tiedMatch !== 'super_over') return refuse('A tied league match is a tie or goes to a super over.');
  if (o.tiedMatch === 'super_over' && sportKeyOf(sport) !== 'cricket') return refuse('A super over for a tied match is cricket’s.');
  if (o.tiedMatch === 'super_over' && format != null && !TIED_MATCH_FORMATS.has(format)) return refuse('A super over for a tied league match is for a league, a round robin or groups.');
  // CH-5 B: the ratings a chess tournament seeds, bands and averages by.
  if (o.ratingSource != null) {
    if (o.ratingSource !== 'sportclan' && o.ratingSource !== 'federation') return refuse('Ratings are the SportClan rating or the typed federation ratings.');
    if (o.ratingSource === 'federation' && sportKeyOf(sport) !== 'chess') return refuse('Typed federation ratings are for chess.');
  }
  if (o.upi != null) { // P2C-17
    const u = o.upi as { vpa?: unknown; payee?: unknown; qr?: unknown };
    if (typeof u !== 'object' || Array.isArray(u)) return refuse('A UPI ID looks like name@bank.');
    // audit A4: a UPI ID and/or a QR image — at least one; an ID given must be one
    if (u.qr != null && !upiQrOk(u.qr)) return refuse('The UPI QR is a picture you upload.');
    if ((u.vpa != null && u.vpa !== '') ? !upiIdOk(u.vpa) : !upiQrOk(u.qr)) return refuse('A UPI ID looks like name@bank.');
    if (u.payee != null && !(typeof u.payee === 'string' && u.payee.trim().length <= 60)) return refuse('The UPI name is up to 60 characters.');
  }
  if (o.playoffs != null) { // P2C-13
    const po = o.playoffs as { kind?: unknown };
    if (typeof po !== 'object' || Array.isArray(po) || po.kind !== 'ipl') return refuse('Play-offs are the IPL kind (top 4) or none.');
    if (format !== 'league' && format !== 'round_robin') return refuse('Play-offs follow a league or a round robin.');
  }
  if (o.withdrawnResults != null && o.withdrawnResults !== 'delete' && o.withdrawnResults !== 'keep' && o.withdrawnResults !== 'halfway') return refuse('A withdrawn player’s group results are deleted, kept, or deleted only before half their matches are played.');
  // Stage 8 · F7 / F8 / F5 and best runners-up: validated here, no app-imposed counts.
  const stage8 = stage8Refusal(format, o);
  if (stage8) return stage8;
  if (o.minPlayers != null && o.minPlayers !== 0 && !whole(o.minPlayers, MIN_PLAYERS)) return refuse('The fewest players a team can play with must be a whole number, 1 or more.');
  if (o.swiss != null) {
    if (format !== 'swiss') return refuse('Swiss rounds are for a Swiss tournament.');
    const r = (o.swiss as { rounds?: unknown }).rounds;
    // Oct 2026: no fixed top — against the field's size where the caller knows it.
    const bad = swissRoundsProblem(r);
    if (bad) return refuse(bad);
    // Stage 12 · CH2.
    const sw = o.swiss as { check?: unknown; lateEntry?: unknown; askUntil?: unknown };
    if (sw.check != null && typeof sw.check !== 'boolean') return refuse('Checking pairings before publishing is on or off.');
    if (sw.lateEntry != null && sw.lateEntry !== 'zero' && sw.lateEntry !== 'half') return refuse('A late entrant’s missed rounds score nothing or half a point.');
    if (sw.askUntil != null && (typeof sw.askUntil !== 'number' || !Number.isInteger(sw.askUntil) || sw.askUntil < 0 || (typeof r === 'number' && sw.askUntil > r))) return refuse('Players can ask for byes up to a round of this Swiss (0: they can’t ask).');
    // Stage 13 · CR9: the top N go on to a knockout — 2 or more (no top; fewer entrants: all of them).
    const ko = (o.swiss as { knockout?: unknown }).knockout;
    if (ko != null && ko !== 0 && (typeof ko !== 'number' || !Number.isInteger(ko) || ko < 2)) return refuse('The knockout after the Swiss takes 2 or more from the table.');
  }
  const catBad = categoryRefusal(o.category, sport);
  if (catBad) return catBad;
  if (o.separateClubs != null) {
    if (typeof o.separateClubs !== 'boolean') return refuse('Keeping clubs apart is on or off.');
    // Stage 12 · CH2: in a Swiss, clubs (or states) are kept apart in the last round.
    if (o.separateClubs && format !== 'knockout' && format !== 'groups_knockout' && format !== 'swiss') return refuse('Keeping clubs apart is for a draw — a knockout, groups or a Swiss.');
  }
  // Stage 11 · PB4: double elimination — a knockout's (or groups → knockout's), alone.
  if (o.doubleElim != null) {
    if (typeof o.doubleElim !== 'boolean') return refuse('Double elimination is on or off.');
    if (o.doubleElim && format && format !== 'knockout' && format !== 'groups_knockout') return refuse('Double elimination is for a knockout.');
    if (o.doubleElim && o.thirdPlace) return refuse('Double elimination has no third-place match — the back draw’s final loser is third.');
    if (o.doubleElim && (o.qualifying != null || o.consolation != null)) return refuse('A double-elimination draw has its own back draw — it can’t be a qualifying or consolation draw.');
  }
  if (o.thirdPlace != null) {
    if (typeof o.thirdPlace !== 'boolean') return refuse('A third-place match is on or off.');
    // Stage 13 · CR9: and the knockout after a Swiss.
    const swissKo = format === 'swiss' && Number((o.swiss as { knockout?: unknown } | undefined)?.knockout ?? 0) >= 2;
    if (o.thirdPlace && format !== 'knockout' && format !== 'groups_knockout' && !swissKo) return refuse('A third-place match is for a knockout.');
  }
  const woBad = walkoverRefusal(sport, o.walkoverScore);
  if (woBad) return woBad;
  return pointsRefusal(sport, o.points);
}

/** The settings to store: known keys only, merged over `current` (an edit sends only what changes). */
export function storedSettings(s: Record<string, any> | null | undefined, current?: TournamentSettings | null): TournamentSettings {
  const out: TournamentSettings = { ...(current ?? {}), v: 1 };
  if (!s) return out;
  if ('points' in s) {
    if (s.points == null) delete out.points;
    else out.points = storedPoints(s.points);
  }
  if ('bestThirds' in s) {
    if (s.bestThirds) out.bestThirds = true;
    else delete out.bestThirds;
  }
  if ('seeding' in s) {
    if (s.seeding) out.seeding = s.seeding;
    else delete out.seeding;
  }
  // CH-5 B: 'federation' kept; 'sportclan' or nothing is the default (stored as nothing).
  if ('ratingSource' in s) {
    if (s.ratingSource === 'federation') out.ratingSource = 'federation';
    else delete out.ratingSource;
  }
  // Stage 9 · T16: a ladder's settings; a box league's (its round is the server's).
  if ('ladder' in s) {
    if (s.ladder) out.ladder = { ...('reach' in s.ladder ? { reach: s.ladder.reach ?? null } : {}), ...(s.ladder.move ? { move: s.ladder.move } : {}) };
    else delete out.ladder;
  }
  if ('box' in s) {
    if (s.box) out.box = { size: Number(s.box.size), up: Number(s.box.up), down: Number(s.box.down), ...(current?.box?.round != null ? { round: current.box.round } : {}) };
    else delete out.box;
  }
  if ('swiss' in s) {
    // The app sets the rounds; `paired` is the server's own bookkeeping.
    // Stage 12 · CH2: the organiser sets check / lateEntry; tpn, requests and draft are the server's.
    if (s.swiss) {
      const cur = current?.swiss;
      out.swiss = {
        rounds: Number(s.swiss.rounds),
        ...(cur?.paired != null ? { paired: cur.paired } : {}),
        ...(s.swiss.check === true ? { check: true } : {}),
        ...(s.swiss.lateEntry === 'half' ? { lateEntry: 'half' as const } : {}),
        ...(typeof s.swiss.askUntil === 'number' ? { askUntil: s.swiss.askUntil } : {}),
        // Stage 13 · CR9: the top N to a knockout — fixed once it's drawn.
        ...(cur?.koDrawn ? { knockout: cur.knockout, koDrawn: true } : typeof s.swiss.knockout === 'number' && s.swiss.knockout >= 2 ? { knockout: s.swiss.knockout } : {}),
        ...(cur?.tpn ? { tpn: cur.tpn } : {}), ...(cur?.requests ? { requests: cur.requests } : {}), ...(cur?.draft ? { draft: cur.draft } : {}),
        ...(cur?.fence ? { fence: cur.fence } : {}), // board audit round 2: the server's, kept by an edit
      };
    }
    else delete out.swiss;
  }
  if ('category' in s) {
    const c = storedCategory(s.category);
    if (c) out.category = c;
    else delete out.category;
  }
  if ('separateClubs' in s) {
    if (s.separateClubs) out.separateClubs = true;
    else delete out.separateClubs;
  }
  if ('thirdPlace' in s) {
    if (s.thirdPlace) out.thirdPlace = true;
    else delete out.thirdPlace;
  }
  if ('doubleElim' in s) { // Stage 11 · PB4
    if (s.doubleElim) out.doubleElim = true;
    else delete out.doubleElim;
  }
  if ('entry' in s) {
    if (s.entry === 'open') out.entry = 'open';
    else delete out.entry;
  }
  if ('restMinutes' in s) {
    if (s.restMinutes) out.restMinutes = s.restMinutes;
    else delete out.restMinutes;
  }
  if ('playDays' in s) {
    // every day is the default: not stored
    if (Array.isArray(s.playDays) && s.playDays.length > 0 && s.playDays.length < 7) out.playDays = [...s.playDays].sort((a, b) => a - b);
    else delete out.playDays;
  }
  if ('walkoverScore' in s) {
    if (s.walkoverScore != null) out.walkoverScore = s.walkoverScore;
    else delete out.walkoverScore;
  }
  // Gap 9: the tie fallback ('seed' is the default, so it isn't stored).
  if ('upi' in s) { // P2C-17
    const vpaOk = !!s.upi && upiIdOk(s.upi.vpa); const qrOk = !!s.upi && upiQrOk(s.upi.qr); // audit A4: an ID and/or a QR
    if (s.upi && (vpaOk || qrOk)) out.upi = { ...(vpaOk ? { vpa: String(s.upi.vpa).trim() } : {}), ...(typeof s.upi.payee === 'string' && s.upi.payee.trim() ? { payee: s.upi.payee.trim() } : {}), ...(qrOk ? { qr: String(s.upi.qr).trim() } : {}) };
    else delete out.upi;
  }
  if ('playoffs' in s) { // P2C-13: the kind is the organiser's; `drawn` stays the server's
    if (s.playoffs && s.playoffs.kind === 'ipl') out.playoffs = { kind: 'ipl', ...((current as { playoffs?: { drawn?: boolean } } | null | undefined)?.playoffs?.drawn ? { drawn: true } : {}) };
    else delete out.playoffs;
  }
  if ('withdrawnResults' in s) {
    if (s.withdrawnResults === 'delete' || s.withdrawnResults === 'halfway') out.withdrawnResults = s.withdrawnResults; // P2C-22
    else delete out.withdrawnResults;
  }
  if ('tieFallback' in s) {
    if (s.tieFallback && s.tieFallback !== 'seed') out.tieFallback = s.tieFallback;
    else delete out.tieFallback;
  }
  if ('tiedMatch' in s) { // P2C-27: a tie is the default, so only a super over is stored
    if ((s as { tiedMatch?: unknown }).tiedMatch === 'super_over') out.tiedMatch = 'super_over';
    else delete out.tiedMatch;
  }
  // Gap 6: the walkover rule (null or 0 clears it).
  for (const k of ['graceMinutes', 'minPlayers'] as const) {
    if (!(k in s)) continue;
    if (s[k]) out[k] = Number(s[k]);
    else delete out[k];
  }
  // Stage 8: awards (F7), lots (F8), best next-placed (groups), discipline (F5). Null / empty clears.
  if ('awards' in s) {
    const list = Array.isArray(s.awards) ? (s.awards as PickedAward[]).map((a) => ({
      title: String(a.title).trim(),
      ...(a.user_id ? { user_id: a.user_id } : {}),
      ...(a.name && String(a.name).trim() ? { name: String(a.name).trim() } : {}),
      ...(a.team_id ? { team_id: a.team_id } : {}),
    })) : [];
    if (list.length) out.awards = list; else delete out.awards;
  }
  if ('lots' in s) {
    if (s.lots && Object.keys(s.lots).length) out.lots = s.lots; else delete out.lots;
  }
  if ('deciders' in s) { // Q31
    if (Array.isArray(s.deciders) && s.deciders.length) out.deciders = s.deciders; else delete out.deciders;
  }
  if ('directSeeds' in s) { // Stage 10 · TT2
    if (s.directSeeds) out.directSeeds = Number(s.directSeeds); else delete out.directSeeds;
  }
  if ('bestNext' in s) {
    if (s.bestNext != null) out.bestNext = Number(s.bestNext); else delete out.bestNext;
  }
  if ('discipline' in s) {
    if (s.discipline) out.discipline = s.discipline; else delete out.discipline;
  }
  if ('squad' in s) {
    if (s.squad) out.squad = s.squad; else delete out.squad;
  }
  // Stage 9 · T7 / T8: a draw's link (null removes it).
  for (const k of ['qualifying', 'consolation'] as const) {
    if (k in s) { if (s[k]) (out as Record<string, unknown>)[k] = s[k]; else delete (out as Record<string, unknown>)[k]; }
  }
  // Stage 9 · T13: kept only when turned off (on is the default).
  if ('waitlist' in s) {
    if (s.waitlist === false) out.waitlist = false; else delete out.waitlist;
  }
  return out;
}

const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

/** Stage 8 · the new settings' checks (shapes only; the organiser chooses the numbers). */
function stage8Refusal(format: string | null | undefined, o: Record<string, any>): Refusal | null {
  if (o.awards != null) {
    if (!Array.isArray(o.awards)) return refuse('Awards are a list.');
    for (const a of o.awards) {
      if (!a || typeof a !== 'object') return refuse('Each award is a title and who it goes to.');
      const title = typeof a.title === 'string' ? a.title.trim() : '';
      if (!title || title.length > AWARD_TITLE_MAX) return refuse(`An award’s title is 1 to ${AWARD_TITLE_MAX} characters.`);
      const name = typeof a.name === 'string' ? a.name.trim() : '';
      if (name.length > AWARD_TITLE_MAX) return refuse(`A name is up to ${AWARD_TITLE_MAX} characters.`);
      if (a.user_id != null && typeof a.user_id !== 'string') return refuse('An award goes to a person on SportClan, a name or a team.');
      if (a.team_id != null && typeof a.team_id !== 'string') return refuse('An award goes to a person on SportClan, a name or a team.');
      if (!a.user_id && !name && !a.team_id) return refuse(`Say who “${title}” goes to.`);
    }
  }
  if (o.lots != null) {
    if (typeof o.lots !== 'object' || Array.isArray(o.lots)) return refuse('A draw of lots is an order of teams.');
    for (const v of Object.values(o.lots)) {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string') || new Set(v).size !== v.length) return refuse('A draw of lots lists each team once.');
    }
  }
  if (o.deciders != null) { // Q31: written by POST /tournaments/:id/decider; kept as it is when the settings come back whole
    if (!Array.isArray(o.deciders) || o.deciders.some((d: any) => !d || typeof d !== 'object' || typeof d.match_id !== 'string' || typeof d.group !== 'string' || !Array.isArray(d.team_ids))) return refuse('A decider match is a group, its match and its two teams.');
  }
  if (o.waitlist != null && typeof o.waitlist !== 'boolean') return refuse('A waitlist is on or off.'); // Stage 9 · T13
  // Stage 9 · T7 / T8: a qualifying or consolation draw of another event (the server checks it's a sibling).
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (o.qualifying != null) {
    const q = o.qualifying;
    if (typeof q !== 'object' || typeof q.into !== 'string' || !UUID.test(q.into)) return refuse('A qualifying draw needs its main draw.');
    if (!whole(q.rounds) || q.rounds < 1) return refuse('A qualifying draw plays 1 round or more.');
    if (format && format !== 'knockout') return refuse('A qualifying draw is a knockout.');
  }
  if (o.consolation != null) {
    const c = o.consolation;
    if (typeof c !== 'object' || typeof c.from !== 'string' || !UUID.test(c.from)) return refuse('A consolation draw needs its main draw.');
    if (c.kind !== 'first_round' && c.kind !== 'first_match') return refuse('A consolation draw takes first-round losers or first-match losers.');
  }
  if (o.qualifying != null && o.consolation != null) return refuse('A draw is a qualifying draw or a consolation draw, not both.');
  // Stage 9 · T16: a ladder's and a box league's own settings.
  const lBad = ladderSettingsProblem(o.ladder) ?? boxSettingsProblem(o.box);
  if (lBad) return refuse(lBad);
  if (o.ladder != null && format && format !== 'ladder') return refuse('Ladder settings are for a ladder.');
  if (o.box != null && format && format !== 'box') return refuse('Box settings are for a box league.');
  // Stage 10 · TT2: seeds straight into the knockout — a whole number, groups → knockout only.
  if (o.directSeeds != null) {
    if (!whole(o.directSeeds) || o.directSeeds < 0) return refuse('The seeds going straight to the knockout is a whole number.');
    if (o.directSeeds > 0 && format && format !== 'groups_knockout') return refuse('Seeds go straight to the knockout in groups → knockout.');
  }
  if (o.bestNext != null) {
    if (!whole(o.bestNext) || o.bestNext < 0) return refuse('The best next-placed teams going through is a whole number.');
    if (format !== 'groups_knockout') return refuse('Best next-placed teams are for groups → knockout.');
  }
  if (o.squad != null) {
    const q = o.squad;
    if (typeof q !== 'object' || Array.isArray(q)) return refuse('Squads are a size and when they lock.');
    if (q.size != null && (!whole(q.size) || q.size < 1)) return refuse('A squad size must be 1 or more, or none.');
    if (q.lock != null && !['draw', 'deadline', 'manual', 'never'].includes(q.lock)) return refuse('Squads lock at the draw, at the entries deadline, when you say, or never.');
    if (q.lockedAt != null && (typeof q.lockedAt !== 'string' || !Number.isFinite(Date.parse(q.lockedAt)))) return refuse('When the squads locked is a date.');
  }
  if (o.discipline != null) {
    const d = o.discipline;
    if (typeof d !== 'object' || Array.isArray(d)) return refuse('Discipline is the yellows for a ban and the matches it lasts.');
    if (d.yellowsForBan != null && (!whole(d.yellowsForBan) || d.yellowsForBan < 1)) return refuse('Yellows for a ban must be 1 or more, or none.');
    if (d.banMatches != null && (!whole(d.banMatches) || d.banMatches < 1)) return refuse('A ban is 1 match or more.');
    if (d.redBanMatches != null && (!whole(d.redBanMatches) || d.redBanMatches < 0)) return refuse('A red card’s ban is 0 matches or more.');
    if (d.resetAfterGroups != null && typeof d.resetAfterGroups !== 'boolean') return refuse('Yellows are wiped after the groups, or not.');
  }
  return null;
}

/** P2C-21 (Dipak, 1 Dec 2026) · a replacement: the team that took a withdrawn team's remaining fixtures. */
export type Replacement = { out: string; in: string; at: string; fixtures: number; by?: string };

/** P2C-12 (Dipak, 1 Dec 2026) · an organiser's points adjustment: + adds, − deducts, with the reason shown to everyone. */
export type PointAdjustment = { id: string; team_id: string; points: number; reason: string; at: string; by?: string };

/** P2C-12 · each team's total adjustment (teams with none are left out). */
export function pointsAdjustMap(settings: unknown): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of ((settings as { pointAdjustments?: PointAdjustment[] } | null)?.pointAdjustments ?? [])) {
    const n = Number(a?.points);
    if (!a?.team_id || !Number.isFinite(n) || n === 0) continue;
    out.set(a.team_id, (out.get(a.team_id) ?? 0) + n);
  }
  for (const [k, v] of out) if (v === 0) out.delete(k);
  return out;
}

/** P2C-12 · why an adjustment can't be stored (null = fine). Points: whole or half, not 0; a reason of 3+ letters. */
export function pointAdjustRefusal(points: unknown, reason: unknown): string | null {
  const n = typeof points === 'number' ? points : Number.NaN;
  if (!Number.isFinite(n) || n === 0 || Math.round(n * 2) !== n * 2) return 'Points are a whole or half number, more or less than 0.';
  if (typeof reason !== 'string' || reason.trim().length < 3) return 'Say why (a few words everyone will see).';
  if (reason.trim().length > 300) return 'Keep the reason under 300 characters.';
  return null;
}

/** P2C-17 · a UPI ID: name@bank (letters, digits, . - _ before the @; letters after). */
export function upiIdOk(v: unknown): v is string {
  return typeof v === 'string' && /^[a-z0-9._-]{2,256}@[a-z][a-z0-9]{1,63}$/i.test(v.trim());
}
/** Audit A4 · a UPI QR image: an uploaded picture's https address (the server checks it is one of its own uploads). */
export function upiQrOk(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length <= 500 && /^https:\/\/\S+$/i.test(v.trim());
}
/** P2C-17 · the UPI pay link a captain's phone opens (their own UPI app; no money passes through SportClan). */
export function upiPayLink(u: { vpa: string; payee?: string | null }, rupees: number, note: string): string { // a QR-only UPI has no link (the app checks vpa first)
  const q = (s: string) => encodeURIComponent(s);
  return `upi://pay?pa=${q(u.vpa.trim())}${u.payee ? `&pn=${q(u.payee)}` : ''}&am=${rupees.toFixed(2)}&cu=INR&tn=${q(note.slice(0, 50))}`;
}

/** P2C-19 · a stream link: https, a real host, up to 300 characters. */
export function watchUrlOk(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 300) return false;
  try { const u = new URL(v.trim()); return u.protocol === 'https:' && /\.[a-z]{2,}$/i.test(u.hostname); } catch { return false; }
}
/** P2C-19 · the link to watch a match: its own, else its tournament's. */
export function watchUrlFor(settings: unknown, matchId?: string | null): string | null {
  const w = (settings as { watch?: { url?: string | null; matches?: Record<string, string> } } | null)?.watch;
  return (matchId && w?.matches?.[matchId]) || w?.url || null;
}

/** P2C-13 · a league / round robin with IPL play-offs. */
export function playoffsOn(t: { format?: string | null; settings?: unknown } | null | undefined): boolean {
  return !!t && (t.format === 'league' || t.format === 'round_robin') && (t.settings as { playoffs?: { kind?: string } } | null)?.playoffs?.kind === 'ipl';
}
/** P2C-13 · its play-offs are drawn (the table stage is over; the Final crowns). */
export function playoffsDrawn(t: { format?: string | null; settings?: unknown } | null | undefined): boolean {
  return playoffsOn(t) && !!(t!.settings as { playoffs?: { drawn?: boolean } }).playoffs?.drawn;
}
/** P2C-13 · names of the play-off matches by round / match_no. */
export function playoffName(round: number | null | undefined, matchNo: number | null | undefined): string {
  if (round === 1) return matchNo === 0 ? 'Qualifier 1' : 'Eliminator';
  if (round === 2) return 'Qualifier 2';
  return 'Final';
}

type TableMatch = { team_a_id?: string | null; team_b_id?: string | null; status?: string | null; score_summary?: unknown };

/** P2C-22 · the withdrawal rule in force ('keep' when none is stored). */
export function withdrawnRule(settings: unknown): 'delete' | 'keep' | 'halfway' {
  const w = (settings as { withdrawnResults?: string } | null)?.withdrawnResults;
  return w === 'delete' || w === 'halfway' ? w : 'keep';
}

/**
 * P2C-22 (Dipak, 1 Dec 2026) · the ICC "half-way" rule. A table match counts as
 * played when it finished on the field: completed, or abandoned as a no-result —
 * never a walkover (the withdrawal's own walkovers included) nor a fixture both
 * sides had left (`withdrawnBoth`).
 */
export function playedOnField(m: { status?: string | null; score_summary?: unknown }): boolean {
  const ss = (m.score_summary ?? {}) as { walkover?: unknown; withdrawnBoth?: unknown };
  if (ss.walkover || ss.withdrawnBoth) return false;
  return m.status === 'completed' || m.status === 'abandoned';
}

/**
 * The withdrawn entries whose table results are deleted: every one with
 * 'delete'; none with 'keep'; with 'halfway', each that played fewer than half
 * its table matches (`matches` = that table's matches, so a group stage counts
 * its group). One with no table match at all played none, so it goes too.
 */
export function deletedWithdrawn(settings: unknown, matches: TableMatch[], withdrawn: Iterable<string>): Set<string> {
  const rule = withdrawnRule(settings);
  const gone = new Set(withdrawn);
  if (rule === 'keep' || gone.size === 0) return new Set();
  if (rule === 'delete') return gone;
  // P2C-21: fixtures a replacement team took over were still the withdrawn team's to play — they count in its total.
  const reps = ((settings as { replacements?: Replacement[] } | null)?.replacements ?? []);
  const out = new Set<string>();
  for (const id of gone) {
    const mine = matches.filter((m) => m.team_a_id === id || m.team_b_id === id);
    const played = mine.filter(playedOnField).length;
    const total = mine.length + reps.filter((r) => r.out === id).reduce((n, r) => n + (Number(r.fixtures) || 0), 0);
    if (played * 2 < total || total === 0) out.add(id);
  }
  return out;
}

/**
 * Badminton gap 6 · what a group table is built from. With `withdrawnResults:
 * 'delete'` (BWF GCR), a withdrawn (or retired-and-withdrawn) entry leaves the
 * table and every match it played is dropped; with 'halfway' (P2C-22) only one
 * that played fewer than half its matches; otherwise nothing changes.
 */
export function tableInputs<M extends TableMatch>(
  settings: unknown, teamIds: string[], matches: M[], withdrawn: Iterable<string>,
): { teamIds: string[]; matches: M[] } {
  const gone = deletedWithdrawn(settings, matches, withdrawn);
  if (gone.size === 0) return { teamIds, matches };
  return {
    teamIds: teamIds.filter((t) => !gone.has(t)),
    matches: matches.filter((m) => !gone.has(m.team_a_id ?? '') && !gone.has(m.team_b_id ?? '')),
  };
}

/**
 * Stage 12 follow-up · the rounds a player may still ask a bye for: after the
 * last round paired (or drafted for the arbiter: that one still can, the draft
 * is paired again), up to the organiser's limit.
 */
export function byeAskRounds(sw: { rounds: number; paired?: number; askUntil?: number } | null | undefined): number[] {
  if (!sw) return [];
  const last = Math.min(sw.rounds, sw.askUntil ?? sw.rounds);
  const out: number[] = [];
  for (let r = (sw.paired ?? 0) + 1; r <= last; r++) out.push(r);
  return out;
}
